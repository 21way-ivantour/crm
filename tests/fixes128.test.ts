import { describe, expect, it } from "vitest";
import { and, eq, isNull, sql } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import { ingest, runMissedMailings } from "../src/domain/ingest";
import { dedupeConversations } from "../src/domain/dedupe";
import { assertClientAccess, assertConversationAccess, assertDealAccess, clientScope } from "../src/domain/access";
import { boardDeals, updateDeal } from "../src/domain/deals";
import { createGuide, guideStats } from "../src/domain/guides";
import { marketingReport, refreshSpendRate, spendRate } from "../src/domain/marketing";
import { reclassifyAdTouches } from "../src/domain/ads";
import { SYSTEM } from "../src/domain/audit";
import { parseAdNames } from "../src/domain/touchpoints";
import { parseEcb, parseNbu } from "../src/connectors/rates";
import { parseZernio } from "../src/connectors/zernio";
import { setRemote } from "../src/connectors/remote";
import { fileResponse } from "../src/lib/files";
import { DEFAULT_ROLES, permissionsSchema } from "../src/lib/permissions";
import { createUser } from "../src/domain/auth";
import { dealsOf, dealTags, igMessage } from "./helpers";

const HEX = (n: number) => n.toString(16).padStart(24, "a");
const MID = (n: number) => `aWdfZAG1faXRlbTox${n}ZDZD`;
const shown = async (clientId: string) => (await db.select().from(schema.messages).where(and(eq(schema.messages.clientId, clientId), sql`(${schema.messages.meta}->>'dupOf') is null`)));
const photo = (user: string, id: string, at: Date, o: { history?: boolean; conv?: string; pmid?: string } = {}) => {
  const ev = igMessage({ user, id, at, conv: o.conv });
  ev.message.text = null;
  ev.message.attachments = [{ kind: "image", url: `zernio://att?m=${id}` }];
  if (o.pmid) ev.message.meta = { platformMessageId: o.pmid };
  ev.history = o.history;
  return ev;
};

describe("запис 128: повідомлення не задвоюються", () => {
  it("альбом фото з вебхука та історії: кожне фото має одну пару, жодне не губиться і не подвоюється", async () => {
    const t = Date.now() - 60_000;
    const { clientId } = await ingest(photo("al", HEX(1), new Date(t)));
    await ingest(photo("al", HEX(2), new Date(t + 400)));
    // Третє фото вебхук пропустив
    for (const [i, d] of [[1, 0], [2, 400], [3, 800]] as const) await ingest(photo("al", MID(i), new Date(t + d), { history: true }));
    // Повторна догрузка нічого не додає
    for (const [i, d] of [[1, 0], [2, 400], [3, 800]] as const) await ingest(photo("al", MID(i), new Date(t + d), { history: true }));
    expect(await shown(clientId!)).toHaveLength(3);
  });

  it("різні ID одного чату у вебхуку й у списку чатів - одна розмова", async () => {
    const t = new Date(Date.now() - 60_000);
    const a = await ingest(igMessage({ user: "one", id: HEX(10), text: "Що входить у ціну?", at: t, conv: "zernio-hex" }));
    const h = igMessage({ user: "one", id: MID(10), text: "Що входить у ціну?", at: t, conv: "ig-thread" });
    h.history = true;
    expect((await ingest(h)).status).toBe("duplicate");
    const convs = await db.select().from(schema.conversations).where(eq(schema.conversations.clientId, a.clientId!));
    expect(convs.filter((c) => !c.mergedIntoId)).toHaveLength(1);
    expect(convs).toHaveLength(2);
    expect(await shown(a.clientId!)).toHaveLength(1);
    // Далі повідомлення приходять під будь-яким ID чату
    await ingest(igMessage({ user: "one", id: MID(11), text: "Яка програма?", conv: "ig-thread" }));
    expect(await shown(a.clientId!)).toHaveLength(2);
  });

  it("старі подвоєні фото прибираються фоновою перевіркою, альбом лишається цілим", async () => {
    const t = Date.now() - 3600_000;
    const { clientId } = await ingest(igMessage({ user: "old", id: HEX(20), at: new Date(t - 60_000) }));
    const conv = (await db.select().from(schema.conversations).where(eq(schema.conversations.clientId, clientId!)))[0]!;
    await db.insert(schema.messages).values([0, 1, 2].flatMap((i) => [HEX(30 + i), MID(30 + i)].map((externalId) => ({
      conversationId: conv.id, clientId, externalId, direction: "in" as const, senderType: "client" as const, text: null, sentAt: new Date(t + i * 300), source: "zernio" as const,
    }))));
    expect(await shown(clientId!)).toHaveLength(7);
    await dedupeConversations(db, { messages: true });
    expect(await shown(clientId!)).toHaveLength(4);
    await dedupeConversations(db, { messages: true });
    expect(await shown(clientId!)).toHaveLength(4);
  });

  it("редагування й видалення знаходять повідомлення за будь-яким ID", async () => {
    const m = igMessage({ user: "ed", id: MID(40), text: "Прывіт" });
    const r = await ingest(m);
    const ref = { provider: "zernio" as const, platform: "instagram" as const, accountExternalId: "ig-1", conversationExternalId: m.conversationExternalId };
    await ingest({ ...ref, kind: "message_edited", externalId: HEX(40), platformMessageId: MID(40), text: "Привіт", at: new Date() });
    await ingest({ ...ref, kind: "message_deleted", externalId: HEX(40), platformMessageId: MID(40), at: new Date() });
    const [msg] = await shown(r.clientId!);
    expect(msg!.text).toBe("Привіт");
    expect(msg!.deletedAt).toBeTruthy();
  });

  it("повідомлення клієнта, поки розмову веде ManyChat (standby), обробляється як звичайне", () => {
    const p = parseZernio({ id: "e1", event: "message.received", data: { account: { accountId: "a1", platform: "instagram" }, conversation: { id: "c1", participantId: "u1" },
      message: { id: HEX(50), platformMessageId: MID(50), text: "Грузія", sender: { id: "u1" }, createdAt: new Date().toISOString() }, metadata: { standby: true } } });
    expect(p.events[0]).toMatchObject({ kind: "message", message: { text: "Грузія", direction: "in" } });
  });
});

describe("записи 128, 131: розсилки", () => {
  const text = "Привіт, майбутня пташко! Хочемо першими познайомити вас з розкладом турів на 2027 рік. Куди плануєте поїхати?";
  const open = async (clientId: string) => (await dealsOf(clientId)).filter((x) => !x.d.deletedAt);

  it("кожен отримувач розсилки одразу стає угодою «В роботі»: мітка «Розсилка», тип «Повторне»; відповідь людини другої угоди не створює", async () => {
    const people: string[] = [];
    for (const u of ["m1", "m2", "m3"]) people.push((await ingest(igMessage({ user: u, out: true, text }))).clientId!);
    await ingest(igMessage({ user: "m2", text: "Цікаво, розкажіть про Японію" }));
    for (const c of people) {
      const deals = await open(c);
      expect(deals.map((x) => x.stage)).toEqual(["in_work"]);
      expect(deals[0]!.d.inquiryType).toBe("repeat");
      expect(await dealTags(deals[0]!.d.id)).toContain("mailing");
    }
  });

  it("отримувачі, які залишились без угоди, отримують її з датою повідомлення; видалену менеджером угоду не повертаємо", async () => {
    const at = new Date(Date.now() - 3600_000);
    const people: string[] = [];
    for (const u of ["n1", "n2", "n3"]) people.push((await ingest(igMessage({ user: u, out: true, text, at }))).clientId!);
    await db.update(schema.touchpoints).set({ dealId: null }).where(eq(schema.touchpoints.clientId, people[0]!));
    const [lost] = await open(people[0]!);
    await db.delete(schema.dealStageHistory).where(eq(schema.dealStageHistory.dealId, lost!.d.id));
    await db.delete(schema.dealTags).where(eq(schema.dealTags.dealId, lost!.d.id));
    await db.delete(schema.deals).where(eq(schema.deals.id, lost!.d.id));
    await db.update(schema.deals).set({ deletedAt: new Date(), deleteReason: "Помилка" }).where(eq(schema.deals.clientId, people[1]!));
    expect(await runMissedMailings()).toBe(1);
    expect(await runMissedMailings()).toBe(0);
    const [deal] = await open(people[0]!);
    expect(deal!.stage).toBe("in_work");
    expect(deal!.d.createdAt.getTime()).toBe(at.getTime());
    expect(deal!.d.inquiryType).toBe("repeat");
    expect(await dealTags(deal!.d.id)).toContain("mailing");
    expect(await open(people[1]!)).toHaveLength(0);
    expect(await open(people[2]!)).toHaveLength(1);
  });

  it("той самий шаблон у відповідь на звернення - не розсилка; особисте повідомлення менеджера створює угоду", async () => {
    await ingest(igMessage({ user: "w1", text: "Яка ціна?" }));
    await ingest(igMessage({ user: "w2", text: "Яка ціна?" }));
    const a = await ingest(igMessage({ user: "w1", out: true, text }));
    const b = await ingest(igMessage({ user: "w2", out: true, text }));
    for (const c of [a, b]) expect((await open(c.clientId!)).map((x) => x.stage)).toEqual(["in_work"]);
    const own = await ingest(igMessage({ user: "w3", out: true, text: "Оксано, добрий день! Ви питали мого колегу про Мадейру на травень, маю для вас два місця." }));
    expect((await open(own.clientId!))[0]!.d.inquiryType).toBe("outbound");
  });
});

describe("запис 128: гайди, реклама, назва угоди", () => {
  it("кнопка ManyChat без посилання: наша відповідь одразу після кодового слова - «надіслано»; пізніша відповідь - ні", async () => {
    const g = await createGuide(db, { country: "Мадейра", keywords: "мадейра", file: { storageKey: "m.pdf", mime: "application/pdf", fileName: "m.pdf", sizeBytes: 1 } });
    const at = Date.now() - 3600_000;
    await ingest(igMessage({ user: "g1", text: "Мадейра", at: new Date(at) }));
    await ingest(igMessage({ user: "g1", out: true, text: "Тримайте гайд", at: new Date(at + 5_000) }));
    await ingest(igMessage({ user: "g2", text: "Мадейра", at: new Date(at) }));
    await ingest(igMessage({ user: "g2", out: true, text: "Вітаю! Чим допомогти?", at: new Date(at + 20 * 60_000) }));
    const st = (await guideStats(db, { from: new Date(at - 1000), to: new Date() })).find((x) => x.id === g.id)!;
    expect(st).toMatchObject({ requested: 2, sent: 1 });
  });

  it("назви кампаній: Ретаргет, НР, НЗ, «/ DM» - не країна", () => {
    const dirs = ["Мадейра", "Мадейра Новий Рік", "Ісландія", "Ісландія Новий Рік", "Південна Африка", "Південна Африка Новий Рік", "Нова Зеландія", "Японія Сакури"]
      .map((name) => ({ id: name, name, aliases: name === "Південна Африка" ? ["пар", "юар"] : [name.toLowerCase()] }));
    const p = (n: string) => parseAdNames([null, n], dirs);
    expect(p("02.12 Ретаргет / DM")).toEqual({ audience: "retarget", geo: null, directionId: null });
    expect(p("Мадейра НР / Ретаргет / DM")).toMatchObject({ audience: "retarget", directionId: "Мадейра Новий Рік" });
    expect(p("04.12 ПАР НР / DM")).toEqual({ audience: "cold", geo: null, directionId: "Південна Африка Новий Рік" });
    expect(p("21.11 НЗ ЧП / DM").directionId).toBe("Нова Зеландія");
    expect(p("Н. Зеландія 13.06.2026").directionId).toBe("Нова Зеландія");
    expect(p("15.12 Ісландія НР Україна / DM")).toEqual({ audience: "cold", geo: "UA", directionId: "Ісландія Новий Рік" });
    expect(p("24.11 Анонси ЧП / Трафік — Ретаргет").audience).toBe("retarget");
  });

  it("ціна кваліфікованого - лише за угодами з реклами; «інша реклама» уточнюється з каталогу", async () => {
    await db.insert(schema.adCatalog).values({ adId: "ad-q", campaignName: "02.12 Ретаргет / DM", audience: "retarget" });
    const day = new Date().toISOString().slice(0, 10);
    await db.insert(schema.adSpendDaily).values({ adId: "ad-q", day, spend: "100.00", impressions: 1, clicks: 1, reach: 1, conversations: 1 });
    const won = async (user: string, adId?: string) => {
      const r = await ingest(igMessage({ user, referral: adId ? { adId, source: "ADS" } : null }));
      const [d] = await dealsOf(r.clientId!);
      await db.update(schema.deals).set({ advancePaidAt: new Date(), ...(adId ? { inquiryType: "ad_other" as const } : {}) }).where(eq(schema.deals.id, d!.d.id));
      if (adId) await db.update(schema.touchpoints).set({ inquiryType: "ad_other", audience: "other" }).where(eq(schema.touchpoints.dealId, d!.d.id));
      return d!.d.id;
    };
    const ad = await won("q1", "ad-q");
    for (const u of ["q2", "q3", "q4"]) await won(u);
    const { total } = await marketingReport(db, new Date(Date.now() - 86400_000), new Date(Date.now() + 86400_000), "campaign");
    expect(total).toMatchObject({ qualified: 4, adQualified: 1, costPerQualified: 100 });
    await reclassifyAdTouches();
    expect((await db.query.deals.findFirst({ where: eq(schema.deals.id, ad) }))!.inquiryType).toBe("ad_retarget");
    expect(await dealTags(ad)).toContain("retarget");
  });

  it("курс $ до EUR: офіційний раз на добу", async () => {
    expect(parseEcb(`<Cube currency='USD' rate='1.25'/><Cube currency='JPY' rate='160'/>`, "USD")).toBe(0.8);
    expect(parseNbu([{ cc: "USD", rate: 40 }, { cc: "EUR", rate: 50 }], "USD")).toBe(0.8);
    let calls = 0;
    setRemote({ eurRate: async () => { calls++; return 0.8512; } });
    expect(await refreshSpendRate(db)).toBe(0.8512);
    expect(await refreshSpendRate(db)).toBeNull();
    expect(calls).toBe(1);
    expect(await spendRate()).toBe(0.8512);
  });

  it("назва угоди йде за напрямком, власна назва не змінюється", async () => {
    const r = await ingest(igMessage({ user: "t1", name: "Олена" }));
    const [d] = await dealsOf(r.clientId!);
    expect(d!.d.title).toBe("Олена · Звернення");
    const [a, b] = await db.select().from(schema.directions).limit(2);
    expect((await updateDeal(db, SYSTEM, d!.d.id, { directionId: a!.id })).title).toBe(`Олена · ${a!.name}`);
    expect((await updateDeal(db, SYSTEM, d!.d.id, { directionId: b!.id })).title).toBe(`Олена · ${b!.name}`);
    await db.update(schema.deals).set({ title: "Весілля на Азорах" }).where(eq(schema.deals.id, d!.d.id));
    expect((await updateDeal(db, SYSTEM, d!.d.id, { directionId: a!.id })).title).toBe("Весілля на Азорах");
  });
});

describe("запис 128: дошка і доступ", () => {
  const perms = permissionsSchema.parse(DEFAULT_ROLES[0]!.permissions);
  it("дошка віддає першу порцію карток, а кількість - по всіх угодах", async () => {
    const admin = await createUser(db, SYSTEM, { login: "b128", fullName: "Адмін", roleCode: "admin", password: "Password1234" });
    for (let i = 0; i < 5; i++) await ingest(igMessage({ user: `bd${i}`, text: `Питання ${i}`, at: new Date(Date.now() - i * 1000) }));
    const u = { id: admin.id, permissions: perms };
    const [all] = await boardDeals(db, u, { pipelineCode: "main" });
    expect(all!.cards).toHaveLength(5);
    const [col] = await boardDeals(db, u, { pipelineCode: "main" }, { [all!.stageId]: 2 });
    expect(col).toMatchObject({ total: 5 });
    expect(col!.cards.map((c) => c.lastText)).toEqual(["Питання 0", "Питання 1"]);
  });

  it("«лише свої угоди» і «лише свої канали» діють і за прямим посиланням", async () => {
    const mine = await createUser(db, SYSTEM, { login: "own1", fullName: "Свої", roleCode: "sales", password: "Password1234" });
    const a = await ingest(igMessage({ user: "ac1" })), b = await ingest(igMessage({ user: "ac2", account: "ig-2" }));
    const [da] = await dealsOf(a.clientId!), [dbl] = await dealsOf(b.clientId!);
    await db.update(schema.deals).set({ responsibleUserId: mine.id }).where(eq(schema.deals.id, da!.d.id));
    const own = { id: mine.id, permissions: { ...perms, scope: "own" as const } };
    await expect(assertClientAccess(db, own, a.clientId!)).resolves.toBe(a.clientId);
    await expect(assertClientAccess(db, own, b.clientId!)).rejects.toThrow();
    await expect(assertDealAccess(db, own, dbl!.d.id)).rejects.toThrow();
    const acc = await db.query.channelAccounts.findFirst({ where: eq(schema.channelAccounts.externalId, "ig-2") });
    const channel = { id: mine.id, permissions: { ...perms, channels: [acc!.id] } };
    const convOf = async (clientId: string) => (await db.query.conversations.findFirst({ where: eq(schema.conversations.clientId, clientId) }))!.id;
    await expect(assertConversationAccess(db, channel, await convOf(b.clientId!))).resolves.toBeTruthy();
    await expect(assertConversationAccess(db, channel, await convOf(a.clientId!))).rejects.toThrow();
    const visible = await db.select({ id: schema.clients.id }).from(schema.clients).where(and(isNull(schema.clients.deletedAt), (await clientScope(db, own)) ?? undefined));
    expect(visible.map((c) => c.id)).toEqual([a.clientId]);
    expect(await clientScope(db, { id: mine.id, permissions: perms })).toBeNull();
  });

  it("файли: фото і PDF відкриваються, сторінка чи SVG від клієнта - лише завантажується", () => {
    const h = (mime: string) => { const r = fileResponse(Buffer.from("x"), mime, { name: "файл.x" }); return [r.headers.get("content-disposition")!.split(";")[0], r.headers.get("x-content-type-options")]; };
    expect(h("image/jpeg")).toEqual(["inline", "nosniff"]);
    expect(h("application/pdf")).toEqual(["inline", "nosniff"]);
    expect(h("text/html")).toEqual(["attachment", "nosniff"]);
    expect(h("image/svg+xml")).toEqual(["attachment", "nosniff"]);
  });
});
