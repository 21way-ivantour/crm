import { afterEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import ExcelJS from "exceljs";
import { remote, setRemote } from "../src/connectors/remote";
import { realSender, setSender, type FileInput, type SendInput } from "../src/connectors/send";
import { db, schema } from "../src/db/client";
import { SYSTEM } from "../src/domain/audit";
import { createUser } from "../src/domain/auth";
import { closeFinishedTasks, runPaymentReminders } from "../src/domain/automation";
import { chatMatches, nameMatch, parseFullName, runBookingMatches } from "../src/domain/bookingMatch";
import { runBookingSheet, saveSheetLink, sheetStatus } from "../src/domain/bookingSheet";
import { createClient, listDuplicateSuggestions, mergeClients, resolveDuplicate } from "../src/domain/clients";
import { clientTrips } from "../src/domain/clientTrips";
import { createDeal } from "../src/domain/deals";
import { documentFromChat } from "../src/domain/documents";
import { ingest } from "../src/domain/ingest";
import { departureGaps } from "../src/domain/members";
import { queueMessage, sendFileNow, sendOne } from "../src/domain/outbound";
import { globalSearch } from "../src/domain/search";
import { clientFeed } from "../src/domain/workspace";
import { kyivDay } from "../src/lib/kyiv";
import { gapsOf, type GapInput } from "../src/lib/missing";
import { DEFAULT_ROLES, permissionsSchema } from "../src/lib/permissions";
import { igMessage } from "./helpers";

const original = { ...remote };
const perms = permissionsSchema.parse(DEFAULT_ROLES[0]!.permissions);
afterEach(() => { setRemote(original); setSender(realSender); });
const admin = { id: "00000000-0000-0000-0000-000000000001", permissions: perms };
const inDays = (n: number) => kyivDay(new Date(Date.now() + n * 86400_000));
const say = async (user: string, name: string, o: Parameters<typeof igMessage>[0] | object = {}) => (await ingest(igMessage({ user, name, ...o }))).clientId!;
const direction = async (code: string) => (await db.query.directions.findFirst({ where: eq(schema.directions.code, code) }))!;
const departure = async (code: string, start: number, end: number, dir = "peru") =>
  (await db.insert(schema.departures).values({ code, title: `Тур ${code}`, directionId: (await direction(dir)).id, startDate: inDays(start), endDate: inDays(end) }).returning())[0]!;
const booked = async (name: string, departureId: string, o: Partial<typeof schema.bookings.$inferInsert> = {}, phone?: string) => {
  const c = await createClient(db, SYSTEM, { displayName: name, phone, origin: "import" });
  const [b] = await db.insert(schema.bookings).values({ clientId: c.id, departureId, status: "Очікує оплати", priceEur: "2600", ...o }).returning();
  return { id: c.id, booking: b! };
};
const user = async () => { const u = await createUser(db, SYSTEM, { login: "boss151", fullName: "Менеджер", roleCode: "admin", password: "Password1234" }); return { id: u.id, permissions: perms }; };

describe("бронь і переписка однієї людини (запис 151)", () => {
  it("імʼя з прізвищем збігається крізь транслітерацію і ніки; саме імʼя, родич і схоже прізвище - ні", () => {
    const f = parseFullName("Гриценко Юлія Олегівна")!;
    expect(["Юлія Гриценко", "Yuliia Hrytsenko", "Julia Gritsenko", "yuliya_gritsenko", "hrytsenkoyuliia", "Гриценко Ю. Юлія"].map((l) => [l, nameMatch(f, [l])])).toEqual(
      ["Юлія Гриценко", "Yuliia Hrytsenko", "Julia Gritsenko", "yuliya_gritsenko", "hrytsenkoyuliia", "Гриценко Ю. Юлія"].map((l) => [l, 2]));
    expect(["Юлія", "Олег Гриценко", "Юлія Грищук", "Yulia ❤️", "Гранченко Юлія"].map((l) => nameMatch(f, [l]))).toEqual([0, 0, 0, 0, 0]);
    expect([nameMatch(f, ["hrytsenko"]), nameMatch(f, ["Гриценко"])]).toEqual([1, 1]);
    expect(parseFullName("Олена")).toBeNull();
  });

  it("підказує чат за телефоном, ПІБ у переписці та іменем; відхилену пару більше не пропонує; звʼязана картка з підказок зникає", async () => {
    const dep = await departure("P1", 30, 40);
    const a = await booked("Гриценко Юлія Олегівна", dep.id), b = await booked("Мороз Ілона", dep.id, {}, "+380671112233"), c = await booked("Шевчук Віра", dep.id);
    await booked("Шевчук Марко", dep.id, { status: "Дитина", role: "Син" });
    const ya = await say("j1", "Yuliia Hrytsenko"), il = await say("i1", "ilona travel", { text: "мій номер 067 111 22 33" }), vi = await say("v1", "V.", { text: "Шевчук Віра Петрівна, паспорт надішлю" });
    await say("x1", "Юлія"); await say("x2", "Олег Гриценко");
    expect(await runBookingMatches(db)).toBe(3);
    expect(await runBookingMatches(db)).toBe(0); // список не змінився
    const of = async (id: string) => (await chatMatches(db, id)).map((m) => [m.clientId, m.reason, m.platform]);
    expect(await of(a.id)).toEqual([[ya, "Однакові імʼя і прізвище", "instagram"]]);
    expect(await of(b.id)).toEqual([[il, "Телефон +380671112233 з переписки збігається", "instagram"]]);
    expect(await of(c.id)).toEqual([[vi, "У переписці є це імʼя і прізвище", "instagram"]]);
    const [s] = await listDuplicateSuggestions(db, 10, a.id);
    await db.update(schema.duplicateSuggestions).set({ status: "dismissed" }).where(eq(schema.duplicateSuggestions.id, s!.id));
    await mergeClients(db, SYSTEM, b.id, il, "Телефон");
    await runBookingMatches(db, new Date(), true);
    expect(await of(a.id)).toEqual([]);
    expect(await of(b.id)).toEqual([]);
    expect((await clientFeed(db, admin, b.id, null)).conversations).toHaveLength(1);
    // Зі спільного списку дублів лишається картка з бронею: з ПІБ з договору і в «Внесли аванс»
    await db.update(schema.clients).set({ customerSince: new Date() }).where(eq(schema.clients.id, c.id));
    const [d] = await listDuplicateSuggestions(db, 10, vi);
    expect([d!.clientA, d!.clientB]).toEqual([c.id, vi]);
    expect(await resolveDuplicate(db, SYSTEM, d!.id, "merge")).toBe("merged");
    expect(await db.query.clients.findFirst({ where: eq(schema.clients.id, c.id) })).toMatchObject({ displayName: "Шевчук Віра", mergedIntoId: null });
  });

  it("схожі прізвища - різні люди, скорочене імʼя - та сама (запис 152)", () => {
    const m = (full: string, ...labels: string[]) => labels.map((l) => nameMatch(parseFullName(full)!, [l]));
    expect(m("Шевченко Оксана Іванівна", "Оксана Шевченко", "Oksana Shevchenko", "Ксюша Шевченко", "Оксана Савченко", "oksana_savchenko")).toEqual([2, 2, 2, 0, 0]);
    expect(m("Шевчук Віра", "Vira Shevchuk", "Вера Савчук")).toEqual([2, 0]);
    expect(m("Лисак Яна", "yana.lysak", "Яна Лисак", "Anna Lysyk", "Anna Lysak")).toEqual([2, 2, 0, 0]);
    expect(m("Мельниченко Олександра", "Sasha Melnychenko", "Саша Мельниченко", "Alexandra Melnichenko", "Олена Мельниченко")).toEqual([2, 2, 2, 0]);
    expect(m("Гончар Олексій", "Alexey Gonchar", "Льоша Гончар", "Алексей Гончар", "Олександр Гончар")).toEqual([2, 2, 2, 0]);
    expect(m("Кравець Ганна", "Anna Kravets", "Аня Кравець", "Яна Кравець")).toEqual([2, 2, 0]);
    expect(m("Лисенко Леся", "Less Lysenko", "Олеся Лисенко")).toEqual([2, 0]);
  });

  it("чат, де названо кількох людей: свій - лише підписаному, трьом не пропонуємо; застаріла підказка зникає і повертається", async () => {
    const dep = await departure("P3", 30, 40);
    const a = await booked("Мельниченко Олександра", dep.id), b = await booked("Тищенко Артем", dep.id);
    const pair = await say("sm", "Sasha Melnychenko", { text: "Мельниченко Олександра та Тищенко Артем" });
    const [c, d, e] = [await booked("Кравець Ганна", dep.id), await booked("Лисак Яна", dep.id), await booked("Гончар Петро", dep.id)];
    await say("col", "Колега", { text: "Кравець Ганна, Лисак Яна, Гончар Петро" });
    const open = async () => (await listDuplicateSuggestions(db)).map((x) => [x.nameA, x.nameB].includes("Колега") ? "колега" : [x.clientA, x.clientB].includes(a.id) && [x.clientA, x.clientB].includes(pair) && x.noChat ? "пара" : "зайве");
    await runBookingMatches(db);
    expect(await open()).toEqual(["пара"]);
    for (const x of [b, c!, d!, e!]) expect(await chatMatches(db, x.id)).toEqual([]);
    await db.insert(schema.bookings).values({ clientId: pair, departureId: dep.id, status: "Очікує оплати", priceEur: "1" });
    await runBookingMatches(db, new Date(), true);
    expect(await open()).toEqual([]);
    await db.delete(schema.bookings).where(eq(schema.bookings.clientId, pair));
    await runBookingMatches(db, new Date(), true);
    expect(await open()).toEqual(["пара"]);
  });

  it("саме прізвище - підказка лише в картці, не в списку для масового обʼєднання", async () => {
    const dep = await departure("P2", 30, 40);
    const a = await booked("Гриценко Юлія", dep.id);
    await say("h1", "hrytsenko");
    await runBookingMatches(db);
    expect(await chatMatches(db, a.id)).toHaveLength(1);
    expect(await listDuplicateSuggestions(db)).toEqual([]);
  });
});

describe("список клієнтів: поїздки, сума, останній тур, інтерес (запис 151)", () => {
  it("скасовані не рахуються; інтерес - відкрита угода не про куплений тур", async () => {
    const past = await departure("S1", -60, -50), next = await departure("S2", 20, 30, "norway");
    const a = await booked("Іваненко Олена", past.id, { status: "Оплачено" });
    await db.insert(schema.bookings).values([{ clientId: a.id, departureId: next.id, status: "Очікує оплати", priceEur: "3000" }, { clientId: a.id, departureId: next.id, status: "Відміна", priceEur: "9000" }]);
    const list = async (money = true) => (await clientTrips(db, [a.id], { money, today: inDays(0) })).get(a.id)!;
    expect(await list()).toEqual({ trips: 2, spent: 5600, last: { id: next.id, title: "Тур S2", start: inDays(20), upcoming: true }, interest: null });
    const { deal: { id } } = await createDeal(db, SYSTEM, { clientId: a.id, directionId: (await direction("norway")).id });
    expect((await list()).interest).toBeNull();
    await db.update(schema.deals).set({ directionId: (await direction("madeira")).id }).where(eq(schema.deals.id, id));
    expect((await list(false))).toMatchObject({ spent: null, interest: { start: null } });
    expect((await list()).interest!.title).toMatch(/Мадейра/);
  });
});

describe("переписка: цитата і файл у документи (запис 151)", () => {
  it("відповідь на вибране повідомлення йде з його ID у месенджері; чужий канал - помилка", async () => {
    const sent: (SendInput | FileInput)[] = [];
    let n = 0;
    setSender({ ...realSender, send: async (i) => { sent.push(i); return { externalId: `out-${++n}` }; }, sendFile: async (i) => { sent.push(i); return { externalId: `file-${++n}`, url: null }; } });
    const u = await user();
    const c = await say("t1", "Олена", { platform: "telegram", provider: "unipile", account: "tg-1", id: "in-1", text: "Який готель?" });
    const other = await say("t2", "Інша", { platform: "telegram", provider: "unipile", account: "tg-1", id: "in-2" });
    const conv = (await db.query.conversations.findFirst({ where: eq(schema.conversations.clientId, c) }))!;
    const msg = async (id: string) => (await db.query.messages.findFirst({ where: eq(schema.messages.externalId, id) }))!.id;
    const ob = await queueMessage(db, u, conv.id, "4 зірки", "key-1234567", await msg("in-1"));
    await sendOne(ob.id);
    await sendFileNow(u, conv.id, { data: Buffer.from("x"), name: "готель.jpg", type: "image/jpeg" }, null, "key-1234568", await msg("in-1"));
    expect(sent.map((s) => s.replyTo)).toEqual(["in-1", "in-1"]);
    const feed = await clientFeed(db, admin, c, null);
    expect(feed.messages.filter((m) => m.direction === "out").map((m) => m.replyTo?.text)).toEqual(["Який готель?", "Який готель?"]);
    await expect(queueMessage(db, u, conv.id, "Ой", "key-1234569", await msg("in-2"))).rejects.toThrow("з цього ж каналу");
    expect(other).not.toBe(c);
  });

  it("фото з чату зберігається в документи один раз", async () => {
    const u = await user();
    const c = await say("d1", "Олена");
    const m = (await db.query.messages.findFirst({ where: eq(schema.messages.clientId, c) }))!;
    const [a] = await db.insert(schema.attachments).values({ messageId: m.id, kind: "image", originalUrl: "https://cdn.test/p", status: "stored" } as never).returning();
    const real = globalThis.fetch;
    let asked = 0;
    globalThis.fetch = (async () => { asked++; return new Response(Buffer.from("jpeg"), { headers: { "content-type": "image/jpeg" } }); }) as never;
    try {
      const r = await documentFromChat(u, { ...SYSTEM, userId: u.id }, c, { attachmentId: a!.id, category: "Паспорт", dealId: null });
      expect((await documentFromChat(u, { ...SYSTEM, userId: u.id }, c, { attachmentId: a!.id, category: "Паспорт", dealId: null })).ids).toEqual(r.ids);
    } finally { globalThis.fetch = real; }
    expect(asked).toBe(1);
    const docs = await db.select().from(schema.clientDocuments).where(eq(schema.clientDocuments.clientId, c));
    expect(docs).toMatchObject([{ category: "Паспорт", mime: "image/jpeg", sourceAttachmentId: a!.id }]);
    expect((await clientFeed(db, admin, c, null)).messages[0]!.attachments[0]).toMatchObject({ docCategory: "Паспорт" });
    const alien = await say("d2", "Інша");
    await expect(documentFromChat(u, SYSTEM, alien, { attachmentId: a!.id, category: "Паспорт", dealId: null })).rejects.toThrow();
  });
});

describe("автоматичні задачі закриваються самі (запис 151)", () => {
  it("оплата надійшла, термін минув, тур завершився", async () => {
    const dep = await departure("T1", 40, 50), old = await departure("T0", -20, -10);
    const plan = { advance: { amount: 600, due: inDays(-5) }, final: { amount: 2000, due: inDays(2) } };
    const { booking: b, id: c } = await booked("Іваненко Олена", dep.id, { plan });
    await runPaymentReminders(db);
    const open = async () => (await db.select().from(schema.tasks).where(and(eq(schema.tasks.clientId, c), eq(schema.tasks.status, "open")))).map((t) => t.autoKey!.split(":").filter((_, i) => i !== 1).join(":")).sort();
    expect(await open()).toEqual([`payover:advance:${inDays(-5)}`, `payremind:final:${inDays(2)}`].sort());
    expect(await closeFinishedTasks(db)).toBe(0);
    await db.insert(schema.payments).values({ bookingId: b.id, amountEur: "600", type: "Аванс", paidAt: inDays(0) } as never);
    expect(await closeFinishedTasks(db)).toBe(1);
    expect(await open()).toEqual([`payremind:final:${inDays(2)}`]);
    await closeFinishedTasks(db, new Date(Date.now() + 4 * 86400_000));
    await runPaymentReminders(db, new Date(Date.now() + 4 * 86400_000));
    expect(await open()).toEqual([`payover:final:${inDays(2)}`]);
    await db.update(schema.bookings).set({ status: "Оплачено" }).where(eq(schema.bookings.id, b.id));
    await closeFinishedTasks(db);
    expect(await open()).toEqual([]);

    const { deal: { id: dealId } } = await createDeal(db, SYSTEM, { clientId: c });
    await db.update(schema.deals).set({ departureId: old.id }).where(eq(schema.deals.id, dealId));
    await db.insert(schema.tasks).values([{ title: "Консьєрж: 1-й день", clientId: c, dealId, kind: "auto_concierge", autoKey: "concierge:x" }, { title: "Своя задача", clientId: c, dealId, kind: "manual" }]);
    await closeFinishedTasks(db);
    expect((await db.select().from(schema.tasks).where(and(eq(schema.tasks.clientId, c), eq(schema.tasks.status, "open")))).map((t) => t.title)).toEqual(["Своя задача"]);
  });
});

describe("«Чого не вистачає» (запис 151)", () => {
  const ready: GapInput = { status: "Оплачено", hasPassport: true, passportValidUntil: "2030-01-01", visaSubmitted: "Не потрібна", visaReceived: false, contractUrl: "https://x", route: "Київ - Ліма", docs: [], balanceEur: "0", dueDate: null };
  it("правила: паспорт пів року після туру, дитина без договору, скасована бронь порожня", () => {
    expect(gapsOf(ready, "2027-05-27")).toEqual({});
    expect(gapsOf({ ...ready, passportValidUntil: "2027-09-01" }, "2027-05-27")).toEqual({ passport: "діє до 01.09.2027" });
    const empty: GapInput = { status: "Очікує оплати", hasPassport: false, passportValidUntil: null, visaSubmitted: null, visaReceived: false, contractUrl: null, route: null, docs: [], balanceEur: "2000", dueDate: "2027-04-01" };
    expect(Object.keys(gapsOf(empty, "2027-05-27"))).toEqual(["passport", "visa", "tickets", "contract", "balance"]);
    expect(Object.keys(gapsOf({ ...empty, docs: ["Паспорт", "Віза", "Квитки", "Договір"] }, null))).toEqual(["balance"]);
    expect(gapsOf({ ...empty, status: "Дитина", balanceEur: "0" }, null).contract).toBeUndefined();
    expect(gapsOf({ ...empty, status: "Відміна" }, null)).toEqual({});
  });
  it("список виїздів рахує, скільком людям чого бракує", async () => {
    const dep = await departure("G1", 20, 30);
    await booked("Іваненко Олена", dep.id, { contractUrl: "https://x", visaSubmitted: "Не потрібна", route: "Київ" });
    await booked("Мороз Ілона", dep.id, { status: "Відміна" });
    const g = (await departureGaps(db, inDays(0))).get(dep.id)!;
    expect(g).toEqual({ people: 1, notReady: 1 });
  });
});

describe("загальний пошук і таблиця бронювань (запис 151)", () => {
  it("знаходить за частиною імені, ніком, телефоном; виїзди - за назвою і напрямком", async () => {
    const dep = await departure("F1", 20, 30);
    const a = await booked("Іваненко Олена", dep.id, { contractNo: "777" }, "+380671112233");
    const b = await say("s1", "Марія", { username: "mari_travel" });
    const ids = async (q: string) => (await globalSearch(db, q, null, { departures: true })).clients.map((c) => c.id);
    expect([await ids("олен"), await ids("0671112233"), await ids("@mari"), await ids("777"), await ids("і")]).toEqual([[a.id], [a.id], [b], [a.id], []]);
    expect((await globalSearch(db, "Перу", null, { departures: true })).departures.map((d) => d.id)).toContain(dep.id);
    expect((await globalSearch(db, "100%_", null, { departures: true })).clients).toEqual([]);
  });

  it("таблиця за посиланням: без змін - не імпортує вдруге; неповна - даних не чіпає", async () => {
    const book = async (rows: number) => {
      const wb = new ExcelJS.Workbook();
      const add = (name: string, head: string[], r: unknown[][]) => { const ws = wb.addWorksheet(name); ws.addRow(head); r.forEach((x) => ws.addRow(x)); };
      add("Тури", ["№", "Напрямок", "Початок", "Завершення", "Ліміт", "Вартість, €", "А"], [[1, "Перу", new Date("2027-10-19"), new Date("2027-10-29"), 20, 2600, "Перу 19–29 жовтня 2027"]]);
      add("Бронювання", ["№ договору", "№ виїзду", "П.І.Б туриста", "Вартість, €", "Статус", "Код клієнта", "Код запису"], Array.from({ length: rows }, (_, i) => [String(100 + i), 1, `Клієнт${"абвгдежзиклмн"[i]} Імʼя`, 2600, "Очікує оплати", `К${i}`, `Р${i}`]));
      return Buffer.from(await wb.xlsx.writeBuffer());
    };
    expect(await runBookingSheet()).toEqual({ skipped: "no_link" });
    await expect(saveSheetLink(SYSTEM, "https://example.com/x")).rejects.toThrow("Google");
    await saveSheetLink(SYSTEM, "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/edit?usp=sharing#gid=0");
    let file = await book(12);
    setRemote({ googleSheet: async (id) => { expect(id).toBe("1AbCdEfGhIjKlMnOpQrStUvWxYz012345"); return file; } });
    expect(await runBookingSheet()).toMatchObject({ bookings: 12, changed: true });
    expect(await runBookingSheet()).toEqual({ skipped: "not_due" });
    expect(await runBookingSheet(true)).toMatchObject({ skipped: "same" });
    file = await book(3);
    await expect(runBookingSheet(true)).rejects.toThrow("неповною");
    expect(await db.select().from(schema.bookings)).toHaveLength(12);
    expect((await sheetStatus()).error).toContain("неповною");
  });
});
