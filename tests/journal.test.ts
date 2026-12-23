import { describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import { ingest } from "../src/domain/ingest";
import { mergeClients, undoMerge } from "../src/domain/clients";
import { boardDeals, deleteDeal, restoreDeal } from "../src/domain/deals";
import { saveStages, createPipeline } from "../src/domain/pipelinesAdmin";
import { addNote, clientFeed, setExcluded, savePassport, readPassport } from "../src/domain/workspace";
import { sourcesReport } from "../src/domain/analytics";
import { dashboard } from "../src/domain/dashboard";
import { permissionsSchema, DEFAULT_ROLES } from "../src/lib/permissions";
import { createUser } from "../src/domain/auth";
import { dealsOf, igMessage } from "./helpers";

const adminPerms = permissionsSchema.parse(DEFAULT_ROLES[0]!.permissions);
async function makeAdmin() {
  const u = await createUser(db, { userId: null }, { login: "boss", fullName: "Адмін", roleCode: "admin", password: "Password1234" });
  return { id: u.id, permissions: adminPerms };
}

const boardIds = async (user: { id: string; permissions: typeof adminPerms }, filter = {}) =>
  (await boardDeals(db, user, { filter })).flatMap((c) => c.cards.map((x) => x.id));

describe("правки з журналу", () => {
  it("видалення угоди: зникає зі списків, відновлення повертає", async () => {
    const admin = await makeAdmin();
    const r = await ingest(igMessage({ user: "d1" }));
    const [d] = await dealsOf(r.clientId!);
    await deleteDeal(db, { userId: admin.id }, d!.d.id, "Тестова заявка", { isAdmin: true });
    expect((await boardIds(admin)).includes(d!.d.id)).toBe(false);
    await restoreDeal(db, { userId: admin.id }, d!.d.id);
    expect((await boardIds(admin)).includes(d!.d.id)).toBe(true);
  });

  it("«Поза воронкою»: нові повідомлення не створюють угод, переписка зберігається", async () => {
    const admin = await makeAdmin();
    const r = await ingest(igMessage({ user: "x1" }));
    const [d] = await dealsOf(r.clientId!);
    await deleteDeal(db, { userId: admin.id }, d!.d.id, "Особистий контакт", { isAdmin: true });
    await setExcluded(db, { userId: admin.id }, r.clientId!, true, "партнер");
    await ingest(igMessage({ user: "x1", text: "Ще раз привіт" }));
    expect((await dealsOf(r.clientId!)).filter((x) => !x.d.deletedAt)).toHaveLength(0);
    expect(await db.$count(schema.messages)).toBe(2);
  });

  it("системні етапи не можна видалити, інші - можна; назву змінювати можна", async () => {
    const admin = await makeAdmin();
    const main = await db.query.pipelines.findFirst({ where: eq(schema.pipelines.code, "main") });
    const st = await db.select().from(schema.stages).where(and(eq(schema.stages.pipelineId, main!.id), eq(schema.stages.isActive, true))).orderBy(schema.stages.sort);
    const withoutLost = st.filter((s) => s.code !== "lost").map((s) => ({ id: s.id, name: s.name, color: s.color, kind: s.kind }));
    await expect(saveStages(db, { userId: admin.id }, main!.id, withoutLost)).rejects.toThrow();
    const withoutBase = st.filter((s) => s.code !== "no_answer").map((s) => ({ id: s.id, name: s.name, color: s.color, kind: s.kind }));
    await expect(saveStages(db, { userId: admin.id }, main!.id, withoutBase)).rejects.toThrow();
    const renamed = st.map((s) => ({ id: s.id, name: s.code === "in_work" ? "Працюємо" : s.name, color: s.color, kind: s.kind }));
    await saveStages(db, { userId: admin.id }, main!.id, [...renamed, { name: "Новий етап", kind: "open" as const }]);
    const after = await db.select().from(schema.stages).where(and(eq(schema.stages.pipelineId, main!.id), eq(schema.stages.isActive, true)));
    expect(after.find((s) => s.code === "in_work")!.name).toBe("Працюємо");
    expect(after.some((s) => s.name === "Новий етап")).toBe(true);
    const p = await createPipeline(db, { userId: admin.id }, { name: "Тестова", copyFromCode: "main" });
    expect(p.code).toMatch(/^p_/);
  });

  it("нотатки: в каналі по часу, в інших каналах - закріплені; переїжджають при обʼєднанні і повертаються", async () => {
    const admin = await makeAdmin();
    const a = await ingest(igMessage({ user: "n1", account: "ig-1" }));
    const b = await ingest(igMessage({ user: "n2", account: "ig-1" }));
    const conv = await db.query.conversations.findFirst({ where: eq(schema.conversations.clientId, b.clientId!) });
    await addNote(db, { userId: admin.id }, { clientId: b.clientId!, conversationId: conv!.id, text: "Хоче Японію" });
    const m = await mergeClients(db, { userId: admin.id }, a.clientId!, b.clientId!, "Вручну");
    const feed = await clientFeed(db, admin, a.clientId!, null);
    expect(feed.notes.map((n) => n.text)).toContain("Хоче Японію");
    expect(feed.events.some((e) => e.kind === "merge")).toBe(true);
    await undoMerge(db, { userId: admin.id }, (m as { mergeId?: string; id?: string }).mergeId ?? (m as { id: string }).id);
    const back = await db.select().from(schema.notes).where(eq(schema.notes.clientId, b.clientId!));
    expect(back).toHaveLength(1);
  });

  it("паспорт зберігається зашифрованим", async () => {
    const admin = await makeAdmin();
    const r = await ingest(igMessage({ user: "p1" }));
    await savePassport(db, { userId: admin.id }, r.clientId!, { number: "FA123456", fullNameLatin: "IVAN PETRENKO" });
    const c = await db.query.clients.findFirst({ where: eq(schema.clients.id, r.clientId!) });
    expect(JSON.stringify(c!.customFields)).not.toContain("FA123456");
    expect(readPassport(c!.customFields)?.number).toBe("FA123456");
  });

  it("фільтри і аналітика не рахують контакти «Поза воронкою»; дашборд рахує звернення", async () => {
    const admin = await makeAdmin();
    const a = await ingest(igMessage({ user: "f1", referral: { adId: "ad1", source: "ADS", adsetName: "RT | Мадейра | UA" } }));
    await ingest(igMessage({ user: "f2" }));
    const from = new Date(Date.now() - 86400000), to = new Date(Date.now() + 60000);
    const before = await sourcesReport(db, from, to, "inquiry_type", {});
    const total = (rows: { deals: number }[]) => rows.reduce((s, r) => s + r.deals, 0);
    expect(total(before)).toBe(2);
    await setExcluded(db, { userId: admin.id }, a.clientId!, true);
    expect(total(await sourcesReport(db, from, to, "inquiry_type", {}))).toBe(1);
    const onlyRt = await boardIds(admin, { inquiryTypes: ["ad_retarget"] });
    expect(onlyRt).toHaveLength(0);
    const dash = await dashboard(db, { from, to, pipelineCode: "main" });
    expect(dash.byDirection.reduce((s, r) => s + r.deals, 0)).toBe(1);
  });
});

import { parseZernio } from "../src/connectors/zernio";
import { storeEvent, processEvent } from "../src/domain/events";

describe("вебхуки Zernio за документацією", () => {
  const acc = { accountId: "ig-acc-1", profileId: "pr1" };
  it("message.received: клієнт береться з message.sender, нік зберігається", async () => {
    const body = { id: "e1", event: "message.received", timestamp: new Date().toISOString(), account: acc,
      conversation: { id: "c1", participantId: "17841", participantName: "Олена К", participantUsername: "olena.k" },
      message: { id: "m1", conversationId: "c1", platform: "instagram", direction: "incoming", text: "Добрий день", sentAt: new Date().toISOString(),
        sender: { id: "17841", name: "Олена К", username: "olena.k" } } };
    const p = parseZernio(body);
    expect(p.events[0]).toMatchObject({ kind: "message", accountExternalId: "ig-acc-1", contact: { externalUserId: "17841", username: "olena.k", displayName: "Олена К" } });
    const id = await storeEvent("zernio", "e1", "message.received", body);
    expect(await processEvent(id!)).toBe("done");
    const ident = await db.query.channelIdentities.findFirst({ where: eq(schema.channelIdentities.externalUserId, "17841") });
    expect(ident?.username).toBe("olena.k");
  });
  it("message.sent: клієнт - з conversation.participant*, а не наш акаунт; sentVia human = з телефону, api = з CRM", async () => {
    const mk = (via: string | null) => ({ id: "e2", event: "message.sent", account: acc,
      conversation: { id: "c2", participantId: "555", participantName: "@ivan_p", participantUsername: "ivan_p" },
      message: { id: "m2", conversationId: "c2", platform: "instagram", direction: "outgoing", text: "Привіт!", sentVia: via, sender: { id: "ig-acc-1", name: "21 Way", username: "21way" } } });
    const a = parseZernio(mk("human")).events[0] as { contact: { externalUserId: string; username: string; displayName: string | null }; message: { senderType: string } };
    expect(a.contact).toMatchObject({ externalUserId: "555", username: "ivan_p", displayName: null });
    expect(a.message.senderType).toBe("native_app");
    expect((parseZernio(mk("api")).events[0] as { message: { senderType: string } }).message.senderType).toBe("user");
    expect((parseZernio(mk("workflow")).events[0] as { message: { senderType: string } }).message.senderType).toBe("automation");
  });
});
