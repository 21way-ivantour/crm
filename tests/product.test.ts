import { describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import { ingest } from "../src/domain/ingest";
import { markAdvance, moveDealToPipeline } from "../src/domain/deals";
import { runProductAutomation } from "../src/domain/automation";
import { purgeDemo } from "../src/domain/purgeDemo";
import { seedDemo } from "../src/domain/demo";
import { replyToComment } from "../src/domain/outbound";
import { setSender, realSender } from "../src/connectors/send";
import { parseZernio } from "../src/connectors/zernio";
import { storeEvent, processEvent } from "../src/domain/events";
import { stageId } from "../src/domain/refs";
import { permissionsSchema, DEFAULT_ROLES } from "../src/lib/permissions";
import { createUser } from "../src/domain/auth";
import { dealsOf, dealTags, igMessage } from "./helpers";

const adminPerms = permissionsSchema.parse(DEFAULT_ROLES[0]!.permissions);
async function makeAdmin() {
  const u = await createUser(db, { userId: null }, { login: "boss", fullName: "Адмін", roleCode: "admin", password: "Password1234" });
  return { id: u.id, permissions: adminPerms };
}
const acc = { accountId: "ig-acc-1", profileId: "pr1" };
async function zernio(body: Record<string, unknown>) {
  const id = await storeEvent("zernio", String(body.id), String(body.event), body);
  return processEvent(id!);
}
const pipelineOf = async (dealId: string) => {
  const d = await db.query.deals.findFirst({ where: eq(schema.deals.id, dealId) });
  const p = await db.query.pipelines.findFirst({ where: eq(schema.pipelines.id, d!.pipelineId) });
  const s = await db.query.stages.findFirst({ where: eq(schema.stages.id, d!.stageId) });
  return { pipeline: p!.code, stage: s!.code, deal: d! };
};

describe("дані клієнта з Instagram (Zernio)", () => {
  it("менеджер написав першим: угода «В роботі»; потім клієнт відповів - імʼя й аватарка замінюють @нік", async () => {
    await zernio({ id: "e-out", event: "message.sent", account: acc,
      conversation: { id: "c9", participantId: "901", participantName: "@marta.trips", participantUsername: "marta.trips" },
      message: { id: "m-out", conversationId: "c9", platform: "instagram", direction: "outgoing", text: "Вітаю! Пишу щодо туру", sentVia: "human" } });
    const ident = await db.query.channelIdentities.findFirst({ where: eq(schema.channelIdentities.externalUserId, "901") });
    let client = await db.query.clients.findFirst({ where: eq(schema.clients.id, ident!.clientId) });
    expect(client!.displayName).toBe("@marta.trips");
    let [d] = await dealsOf(client!.id);
    expect(d!.stage).toBe("in_work");
    expect(d!.d.inquiryType).toBe("outbound");

    await zernio({ id: "e-in", event: "message.received", account: acc,
      conversation: { id: "c9", participantId: "901", participantName: "Марта Коваль", participantUsername: "marta.trips" },
      message: { id: "m-in", conversationId: "c9", platform: "instagram", direction: "incoming", text: "Добрий день", sentAt: new Date().toISOString(),
        sender: { id: "901", name: "Марта Коваль", username: "marta.trips", picture: "https://cdn.example/a.jpg", instagramProfile: { isFollower: true } } } });
    client = await db.query.clients.findFirst({ where: eq(schema.clients.id, ident!.clientId) });
    expect(client!.displayName).toBe("Марта Коваль");
    expect(client!.avatarUrl).toBe("https://cdn.example/a.jpg");
    [d] = await dealsOf(client!.id);
    expect(d!.d.title.startsWith("Марта Коваль")).toBe(true);
    expect((await dealsOf(client!.id))).toHaveLength(1);
    const msgs = await db.select().from(schema.messages).where(eq(schema.messages.clientId, client!.id));
    expect(msgs).toHaveLength(2);
  });

  it("імʼя, введене менеджером вручну, не перезаписується профілем", async () => {
    const r = await ingest(igMessage({ user: "77", username: "oleg" }));
    await db.update(schema.clients).set({ displayName: "Олег Петренко" }).where(eq(schema.clients.id, r.clientId!));
    await ingest(igMessage({ user: "77", username: "oleg", name: "Oleh P." }));
    const c = await db.query.clients.findFirst({ where: eq(schema.clients.id, r.clientId!) });
    expect(c!.displayName).toBe("Олег Петренко");
  });
});

describe("коментарі під постами (запис 36)", () => {
  const comment = (id: string, o: Record<string, unknown> = {}) => ({ id: `ev-${id}`, event: "comment.received", account: { ...acc, platform: "instagram", username: "ivantour.blog" },
    comment: { id, postId: "post-1", platformPostId: "1789", platform: "instagram", text: "Скільки коштує?", createdAt: new Date().toISOString(),
      author: { id: "333", username: "anna_travel", name: "Анна", picture: "https://cdn.example/anna.jpg", isOwnAccount: false }, isReply: false, ...o },
    post: { id: "post-1", platformPostId: "1789", content: "Ісландія 2027", permalink: "https://instagram.com/p/xyz" } });

  it("коментар створює угоду «Коментар» з даними поста; свій коментар ігнорується", async () => {
    expect(await zernio(comment("cm1"))).toBe("done");
    const ident = await db.query.channelIdentities.findFirst({ where: eq(schema.channelIdentities.externalUserId, "333") });
    const [d] = await dealsOf(ident!.clientId);
    expect(d!.d.inquiryType).toBe("comment");
    expect(await dealTags(d!.d.id)).toContain("comment");
    const m = await db.query.messages.findFirst({ where: eq(schema.messages.externalId, "comment:cm1") });
    expect((m!.meta as Record<string, unknown>).permalink).toBe("https://instagram.com/p/xyz");
    const c = await db.query.clients.findFirst({ where: eq(schema.clients.id, ident!.clientId) });
    expect(c!.avatarUrl).toBe("https://cdn.example/anna.jpg");
    const own = parseZernio(comment("cm2", { author: { id: "1", isOwnAccount: true } }));
    expect(own.events[0]!.kind).toBe("ignored");
  });

  it("коментар під оголошенням - рекламне джерело; відповідь в особисті лише один раз", async () => {
    await zernio(comment("cm3", { ad: { id: "ad-5", title: "RT | Ісландія | UA" } }));
    const ident = await db.query.channelIdentities.findFirst({ where: eq(schema.channelIdentities.externalUserId, "333") });
    const [d] = await dealsOf(ident!.clientId);
    expect(d!.d.inquiryType).not.toBe("comment");
    expect(await dealTags(d!.d.id)).toContain("comment");
    const admin = await makeAdmin();
    const calls: string[] = [];
    setSender({ send: async () => ({ externalId: "x" }), replyComment: async (i) => { calls.push(i.mode); return { externalId: `r-${calls.length}` }; } });
    try {
      const m = await db.query.messages.findFirst({ where: eq(schema.messages.externalId, "comment:cm3") });
      await replyToComment(admin, { messageId: m!.id, mode: "private", text: "Надіслала деталі в Direct", idempotencyKey: "k-private-1" });
      await expect(replyToComment(admin, { messageId: m!.id, mode: "private", text: "Ще раз", idempotencyKey: "k-private-2" })).rejects.toThrow(/уже написали/);
      await replyToComment(admin, { messageId: m!.id, mode: "public", text: "Дякуємо! Написали вам", idempotencyKey: "k-public-1" });
      expect(calls).toEqual(["private", "public"]);
    } finally { setSender(realSender); }
  });
});

describe("воронки Продажі → Продукт → Повторні (записи 33-35)", () => {
  it("аванс: угода переходить у «Продукт», людина стає клієнтом; нове повідомлення піднімає ту саму угоду", async () => {
    const admin = await makeAdmin();
    const r = await ingest(igMessage({ user: "a1" }));
    const [d] = await dealsOf(r.clientId!);
    await markAdvance(db, { userId: admin.id }, d!.d.id, { amountEur: "500" });
    const st = await pipelineOf(d!.d.id);
    expect(st).toMatchObject({ pipeline: "product", stage: "booking" });
    const c = await db.query.clients.findFirst({ where: eq(schema.clients.id, r.clientId!) });
    expect(c!.customerSince).not.toBeNull();
    await ingest(igMessage({ user: "a1", text: "Коли виїзд?" }));
    expect(await dealsOf(r.clientId!)).toHaveLength(1);
  });

  it("автоматика за датами виїзду: В турі → Відгук → Повторні продажі, із задачами", async () => {
    const admin = await makeAdmin();
    const r = await ingest(igMessage({ user: "a2" }));
    const [d] = await dealsOf(r.clientId!);
    const dep = await db.query.departures.findFirst();
    await db.update(schema.departures).set({ startDate: "2027-01-10", endDate: "2027-01-17" }).where(eq(schema.departures.id, dep!.id));
    await db.update(schema.deals).set({ departureId: dep!.id }).where(eq(schema.deals.id, d!.d.id));
    await markAdvance(db, { userId: admin.id }, d!.d.id, { amountEur: "300" });
    await runProductAutomation(db, new Date("2027-01-10T08:00:00Z"));
    expect((await pipelineOf(d!.d.id)).stage).toBe("on_tour");
    await runProductAutomation(db, new Date("2027-01-25T08:00:00Z"));
    expect((await pipelineOf(d!.d.id)).stage).toBe("review");
    const tasks = await db.select().from(schema.tasks).where(eq(schema.tasks.dealId, d!.d.id));
    expect(tasks.map((t) => t.kind).sort()).toEqual(["auto_concierge", "auto_concierge", "auto_review"]);
    await db.update(schema.deals).set({ stageChangedAt: new Date("2027-01-25T08:00:00Z") }).where(eq(schema.deals.id, d!.d.id));
    await runProductAutomation(db, new Date("2027-02-02T08:00:00Z"));
    expect(await pipelineOf(d!.d.id)).toMatchObject({ pipeline: "retention", stage: "after_trip" });
    const hist = await db.select().from(schema.dealStageHistory).where(eq(schema.dealStageHistory.dealId, d!.d.id));
    expect(hist.map((h) => h.reason)).toEqual(expect.arrayContaining(["advance_paid", "auto_tour_started", "auto_review", "auto_retention"]));
  });

  it("ручний перенос у воронку: якщо інший менеджер уже перемістив угоду - конфлікт", async () => {
    const admin = await makeAdmin();
    const r = await ingest(igMessage({ user: "a3" }));
    const [d] = await dealsOf(r.clientId!);
    const target = await stageId(db, "retention", "after_trip");
    await expect(moveDealToPipeline(db, { userId: admin.id }, d!.d.id, target, { expectedStageId: target })).rejects.toThrow(/перемістив/);
    await moveDealToPipeline(db, { userId: admin.id }, d!.d.id, target, { expectedStageId: d!.d.stageId });
    expect((await pipelineOf(d!.d.id)).pipeline).toBe("retention");
  });
});

describe("видалення демо-записів", () => {
  it("демо видаляється, справжня переписка лишається", async () => {
    await db.transaction((tx) => seedDemo(tx));
    const real = await ingest(igMessage({ user: "real-1", account: "17841400000", username: "real.person" }));
    const r = await db.transaction((tx) => purgeDemo(tx));
    expect(r.clients).toBeGreaterThan(3);
    const left = await db.select().from(schema.clients);
    expect(left.map((c) => c.id)).toEqual([real.clientId]);
    expect(await db.$count(schema.channelAccounts, and(eq(schema.channelAccounts.externalId, "17841400000")))).toBe(1);
    expect(await db.$count(schema.messages)).toBe(1);
  });
});
