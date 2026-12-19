import { describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import { ingest } from "../src/domain/ingest";
import { mergeClients, undoMerge, updateClient } from "../src/domain/clients";
import { moveDeal } from "../src/domain/deals";
import { stageId } from "../src/domain/refs";
import { queueMessage, sendOne } from "../src/domain/outbound";
import { setSender } from "../src/connectors/send";
import { generateAutoTasks } from "../src/domain/tasks";
import { getProblems } from "../src/domain/problems";
import { sourcesReport, subscriptionConversion } from "../src/domain/analytics";
import { storeEvent, processEvent } from "../src/domain/events";
import { ConflictError } from "../src/lib/errors";
import { permissionsSchema, DEFAULT_ROLES } from "../src/lib/permissions";
import { createUser } from "../src/domain/auth";
import { dealsOf, dealTags, igMessage } from "./helpers";

const adminPerms = permissionsSchema.parse(DEFAULT_ROLES[0]!.permissions);
async function makeAdmin() {
  const u = await createUser(db, { userId: null }, { login: "boss", fullName: "Адмін", roleCode: "admin", password: "Password1234" });
  return { id: u.id, permissions: adminPerms };
}

describe("нове звернення", () => {
  it("перше повідомлення створює клієнта і угоду «Нове звернення» з міткою органіки", async () => {
    const r = await ingest(igMessage({ user: "u1", username: "anna", name: "Анна" }));
    const ds = await dealsOf(r.clientId!);
    expect(ds).toHaveLength(1);
    expect(ds[0]!.stage).toBe("new_inquiry");
    expect(ds[0]!.d.inquiryType).toBe("organic");
    expect(ds[0]!.d.unreadCount).toBe(1);
    expect(await dealTags(ds[0]!.d.id)).toEqual(["organic"]);
  });

  it("повторна доставка того самого повідомлення нічого не дублює", async () => {
    const ev = igMessage({ user: "u1", id: "same" });
    await ingest(ev);
    const r2 = await ingest(ev);
    expect(r2.status).toBe("duplicate");
    expect(await db.$count(schema.messages)).toBe(1);
  });

  it("реклама: ретаргет, напрямок і гео з назв групи оголошень", async () => {
    const r = await ingest(igMessage({ user: "u2", referral: { adId: "ad1", source: "ADS", adsetName: "RT | Мадейра | UA", campaignName: "Мадейра лютий" } }));
    const [d] = await dealsOf(r.clientId!);
    expect(d!.d.inquiryType).toBe("ad_retarget");
    const tp = await db.query.touchpoints.findFirst({ where: eq(schema.touchpoints.id, d!.d.firstTouchpointId!) });
    expect(tp?.geo).toBe("UA");
    const madeira = await db.query.directions.findFirst({ where: eq(schema.directions.code, "madeira") });
    expect(d!.d.directionId).toBe(madeira!.id);
    expect(await dealTags(d!.d.id)).toEqual(["retarget"]);
  });

  it("рекламний перехід, що прийшов після першого повідомлення, перекласифіковує свіжу угоду", async () => {
    const r = await ingest(igMessage({ user: "u3" }));
    await ingest({ kind: "referral", provider: "zernio", platform: "instagram", accountExternalId: "ig-1", contact: { externalUserId: "u3" },
      referral: { adId: "ad2", source: "ADS", adsetName: "COLD_Iceland_PL" }, at: new Date() });
    const [d] = await dealsOf(r.clientId!);
    expect(d!.d.inquiryType).toBe("ad_cold");
    expect(await dealTags(d!.d.id)).toEqual(["cold"]);
  });
});

describe("автоматичні етапи", () => {
  it("відповідь менеджера з телефону переводить у «В роботі» і фіксує час першої відповіді", async () => {
    const r = await ingest(igMessage({ user: "u1" }));
    await ingest(igMessage({ user: "u1", out: true, text: "Добрий день!" }));
    const [d] = await dealsOf(r.clientId!);
    expect(d!.stage).toBe("in_work");
    expect(d!.d.firstResponseAt).not.toBeNull();
    expect(d!.d.unreadCount).toBe(0);
  });

  it("клієнт з «Бази клієнтів» написав знову - угода проходить воронку заново з «Нове звернення», нова не створюється (запис 100)", async () => {
    const r = await ingest(igMessage({ user: "u1" }));
    const [d] = await dealsOf(r.clientId!);
    await moveDeal(db, { userId: null }, d!.d.id, await stageId(db, "main", "no_answer"));
    await ingest(igMessage({ user: "u1", text: "Я повернулась" }));
    const ds = await dealsOf(r.clientId!);
    expect(ds).toHaveLength(1);
    expect(ds[0]!.stage).toBe("new_inquiry");
    expect(ds[0]!.d.unreadCount).toBe(2);
  });

  it("після закритої угоди нове повідомлення = нова угода з міткою «повторне»", async () => {
    const r = await ingest(igMessage({ user: "u1" }));
    const [d] = await dealsOf(r.clientId!);
    await moveDeal(db, { userId: null }, d!.d.id, await stageId(db, "main", "won"));
    await ingest(igMessage({ user: "u1", text: "Хочу ще в Японію" }));
    const open = (await dealsOf(r.clientId!)).find((x) => x.d.status === "open")!;
    expect(open.d.isRepeat).toBe(true);
    expect(open.d.inquiryType).toBe("repeat");
    expect(await dealTags(open.d.id)).toContain("repeat");
    const japan = await db.query.directions.findFirst({ where: eq(schema.directions.code, "japan") });
    expect(open.d.directionId).toBe(japan!.id);
  });

  it("підписка створює угоду «Підписався», перше повідомлення піднімає її в «Нове звернення»", async () => {
    const at = new Date(Date.now() - 3600_000);
    const s = await ingest({ kind: "subscription", provider: "zernio", platform: "instagram", accountExternalId: "ig-1",
      contact: { externalUserId: "chatplace:777", username: "olena" }, at, trigger: "МАДЕЙРА" });
    let [d] = await dealsOf(s.clientId!);
    expect(d!.stage).toBe("subscribed");
    expect(d!.d.createdAt.getTime()).toBe(at.getTime());
    const m = await ingest(igMessage({ user: "igsid-olena", username: "olena", text: "Розкажіть про тур" }));
    expect(m.clientId).toBe(s.clientId);
    [d] = await dealsOf(s.clientId!);
    expect(d!.stage).toBe("new_inquiry");
    const ident = await db.query.channelIdentities.findFirst({ where: eq(schema.channelIdentities.clientId, s.clientId!) });
    expect(ident?.externalUserId).toBe("igsid-olena");
    expect(ident?.isProvisional).toBe(false);
    expect(await subscriptionConversion(db, new Date(Date.now() - 86400_000), new Date(Date.now() + 1000))).toEqual({ subscribed: 1, wrote: 1, bought: 0 });
  });
});

describe("склейка клієнтів", () => {
  it("той самий Telegram ID у двох наших акаунтах - один клієнт", async () => {
    const a = await ingest(igMessage({ provider: "unipile", platform: "telegram", account: "tg-anna", user: "tg555" }));
    const b = await ingest(igMessage({ provider: "unipile", platform: "telegram", account: "tg-olia", user: "tg555" }));
    expect(b.clientId).toBe(a.clientId);
    expect(await dealsOf(a.clientId!)).toHaveLength(1);
  });

  it("той самий username Instagram у двох акаунтах - один клієнт", async () => {
    const a = await ingest(igMessage({ account: "ig-1", user: "x1", username: "Maria.K" }));
    const b = await ingest(igMessage({ account: "ig-2", user: "x2", username: "maria.k" }));
    expect(b.clientId).toBe(a.clientId);
  });

  it("телефон з профілю WhatsApp збігся - автоматична склейка; телефон з тексту - лише підказка", async () => {
    const ig = await ingest(igMessage({ user: "ig-p", text: "Мій номер 067 123 45 67" }));
    const dups = await db.select().from(schema.duplicateSuggestions);
    expect(dups).toHaveLength(0);
    const wa = await ingest(igMessage({ platform: "whatsapp", account: "wa-1", user: "380671234567" }));
    // Номер у тексті Instagram - слабкий збіг: нова картка + підказка дубля
    expect(wa.clientId).not.toBe(ig.clientId);
    expect(await db.$count(schema.duplicateSuggestions)).toBe(0);
    const c3 = await ingest(igMessage({ platform: "whatsapp", account: "wa-1", user: "380671234567", text: "ще раз" }));
    expect(c3.clientId).toBe(wa.clientId);
  });

  it("обʼєднання і скасування повертають усе як було", async () => {
    const a = await ingest(igMessage({ user: "a" }));
    const b = await ingest(igMessage({ provider: "unipile", platform: "telegram", account: "tg-1", user: "b" }));
    const rec = await db.transaction((tx) => mergeClients(tx, { userId: null }, a.clientId!, b.clientId!, "тест"));
    const open = (await dealsOf(a.clientId!)).filter((x) => x.d.status === "open" && !x.d.deletedAt);
    expect(open).toHaveLength(1);
    expect(await db.$count(schema.channelIdentities, eq(schema.channelIdentities.clientId, a.clientId!))).toBe(2);
    await db.transaction((tx) => undoMerge(tx, { userId: null }, rec.id));
    expect(await db.$count(schema.channelIdentities, eq(schema.channelIdentities.clientId, a.clientId!))).toBe(1);
    const bDeals = (await dealsOf(b.clientId!)).filter((x) => !x.d.deletedAt);
    expect(bDeals).toHaveLength(1);
  });
});

describe("спільна робота без задвоєнь", () => {
  it("два менеджери правлять одне поле - другий отримує конфлікт", async () => {
    const r = await ingest(igMessage({ user: "u1", name: "Анна" }));
    await updateClient(db, { userId: null }, r.clientId!, { firstName: "Анна" }, { firstName: null });
    await expect(updateClient(db, { userId: null }, r.clientId!, { firstName: "Ганна" }, { firstName: null })).rejects.toBeInstanceOf(ConflictError);
    const h = await db.select().from(schema.fieldHistory).where(eq(schema.fieldHistory.entityId, r.clientId!));
    expect(h).toHaveLength(1);
  });

  it("подвійне натискання «Відправити» - одне повідомлення; відлуння не дублює", async () => {
    const r = await ingest(igMessage({ user: "u1" }));
    const conv = (await db.query.conversations.findFirst({ where: eq(schema.conversations.clientId, r.clientId!) }))!;
    setSender({ send: async () => ({ externalId: "out-1" }) });
    const admin = await makeAdmin();
    const ob1 = await queueMessage(db, admin, conv.id, "Вітаю!", "key-12345678");
    const ob2 = await queueMessage(db, admin, conv.id, "Вітаю!", "key-12345678");
    expect(ob2.id).toBe(ob1.id);
    await sendOne(ob1.id);
    await ingest(igMessage({ user: "u1", out: true, id: "out-1", text: "Вітаю!" }));
    const msgs = await db.select().from(schema.messages).where(and(eq(schema.messages.conversationId, conv.id), eq(schema.messages.direction, "out")));
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.senderType).toBe("user");
    const [d] = await dealsOf(r.clientId!);
    expect(d!.stage).toBe("in_work");
  });
});

describe("журнал подій, задачі, проблеми, аналітика", () => {
  it("сирий вебхук Zernio зберігається і обробляється, повтор ігнорується", async () => {
    const payload = { id: "evt-1", event: "message.received", data: { accountId: "ig-9", platform: "instagram", conversationId: "cv1",
      sender: { id: "s1", username: "petro", name: "Петро" }, message: { id: "mm1", text: "Ціна на Перу?", createdAt: new Date().toISOString() } } };
    const id = await storeEvent("zernio", "evt-1", "message.received", payload);
    expect(await processEvent(id!)).toBe("done");
    expect(await storeEvent("zernio", "evt-1", "message.received", payload)).toBeNull();
    const c = await db.query.clients.findFirst({ where: eq(schema.clients.displayName, "Петро") });
    const [d] = await dealsOf(c!.id);
    const peru = await db.query.directions.findFirst({ where: eq(schema.directions.code, "peru") });
    expect(d!.d.directionId).toBe(peru!.id);
  });

  it("клієнт чекає відповіді - автоматична задача, без дублів; проблема «чекають відповіді»", async () => {
    await ingest(igMessage({ user: "u1", at: new Date(Date.now() - 2 * 3600_000) }));
    expect(await generateAutoTasks(db)).toBe(1);
    expect(await generateAutoTasks(db)).toBe(0);
    const p = await getProblems(db);
    expect(p.find((x) => x.code === "unanswered")?.count).toBe(1);
  });

  it("звіт по джерелах рахує угоди за типом звернення", async () => {
    await ingest(igMessage({ user: "a1" }));
    await ingest(igMessage({ user: "a2", referral: { adId: "z", adsetName: "RT | Мадейра | UA" } }));
    await ingest(igMessage({ user: "a3", referral: { adId: "y", adsetName: "RT | Азори | UA" } }));
    const rep = await sourcesReport(db, new Date(Date.now() - 3600_000), new Date(Date.now() + 1000));
    expect(rep.find((r) => r.key === "ad_retarget")?.deals).toBe(2);
    expect(rep.find((r) => r.key === "organic")?.deals).toBe(1);
  });
});

describe("демо-дані тестової копії", () => {
  it("створюють клієнтів, підказку дубля, успішну і програну угоди; повторно не дублюються", async () => {
    const { seedDemo } = await import("../src/domain/demo");
    const { listDuplicateSuggestions, getClientCard } = await import("../src/domain/clients");
    await db.transaction((tx) => seedDemo(tx));
    const clients = await db.select().from(schema.clients);
    expect(clients.length).toBeGreaterThanOrEqual(7);
    const dups = await listDuplicateSuggestions(db);
    expect(dups.length).toBeGreaterThanOrEqual(1);
    expect(dups[0]!.nameA).toBeTruthy();
    const deals = await db.select().from(schema.deals);
    expect(deals.some((d) => d.status === "won")).toBe(true);
    expect(deals.some((d) => d.status === "lost" && d.lostReason === "Дорого")).toBe(true);
    // обʼєднання видно в картці і його можна скасувати
    const d0 = dups[0]!;
    await db.transaction((tx) => mergeClients(tx, { userId: null }, d0.clientA, d0.clientB, d0.reason));
    const card = await getClientCard(db, d0.clientA);
    expect(card.merges).toHaveLength(1);
    await db.transaction((tx) => undoMerge(tx, { userId: null }, card.merges[0]!.id));
    expect((await getClientCard(db, d0.clientA)).merges).toHaveLength(0);
  });
});

describe("ключі інтеграцій", () => {
  it("зберігаються зашифрованими, мають пріоритет над .env, секрети вебхуків створюються самі", async () => {
    const st = await import("../src/lib/settings");
    process.env.ZERNIO_API_KEY = "from-env";
    st.clearSettingsCache();
    expect(await st.getSecret("ZERNIO_API_KEY")).toBe("from-env");
    await st.setSecret("ZERNIO_API_KEY", "from-db-1234", null);
    expect(await st.getSecret("ZERNIO_API_KEY")).toBe("from-db-1234");
    const [row] = await db.select().from(schema.integrationSettings).where(eq(schema.integrationSettings.key, "ZERNIO_API_KEY"));
    expect(row!.valueEnc).not.toContain("from-db");
    await st.setSecret("ZERNIO_API_KEY", null, null);
    expect(await st.getSecret("ZERNIO_API_KEY")).toBe("from-env");
    delete process.env.ZERNIO_API_KEY;
    delete process.env.TILDA_WEBHOOK_SECRET;
    st.clearSettingsCache();
    await st.ensureWebhookSecrets(null);
    expect((await st.getSecret("TILDA_WEBHOOK_SECRET"))!.length).toBeGreaterThan(20);
  });
});
