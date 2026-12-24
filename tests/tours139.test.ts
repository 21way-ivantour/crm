import { describe, expect, it } from "vitest";
import { and, eq, isNull } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import { SYSTEM } from "../src/domain/audit";
import { createUser } from "../src/domain/auth";
import { importBookingSheet } from "../src/domain/bookings";
import { setFromThreads, updateDeal } from "../src/domain/deals";
import { ingest } from "../src/domain/ingest";
import { marketingReport } from "../src/domain/marketing";
import { seedReference } from "../src/domain/seed";
import { saveState } from "../src/domain/syncState";
import { runTourBackfill } from "../src/domain/tours";
import { countriesIn, namedTour, sameCountry } from "../src/lib/countries";
import { dealsOf, dealTags, igMessage } from "./helpers";

const HELLO = "Вітаю! Мене цікавить жіночий ретрит на Мадейрі з Оленою Шоптенко від 21WAY × Hush! Dancepy. Хочу дізнатися деталі та забронювати місце.";
const ago = (min: number) => new Date(Date.now() - min * 60_000);
const tg = async (user: string, text: string, at: Date, out = false) =>
  (await ingest(igMessage({ user, text, at, out, name: user, platform: "telegram", provider: "unipile", account: "tg-1" }))).clientId!;
const deal = async (clientId: string) => (await dealsOf(clientId))[0]!.d;
const dir = async (code: string) => (await db.query.directions.findFirst({ where: eq(schema.directions.code, code) }))!;
const shoptenko = async () => (await db.query.departures.findFirst({ where: eq(schema.departures.directionId, (await dir("madeira_shoptenko")).id) }))!;

describe("запис 139: «Мадейра з Оленою Шоптенко»", () => {
  it("напрямок і заїзд 21–27 лютого 2027 є в CRM, повторний запуск їх не дублює", async () => {
    await seedReference(db);
    const all = await db.select().from(schema.departures).where(eq(schema.departures.directionId, (await dir("madeira_shoptenko")).id));
    expect(all.map((d) => [d.title, d.startDate, d.endDate])).toEqual([["Мадейра з Оленою Шоптенко 21–27 лютого 2027", "2027-02-21", "2027-02-27"]]);
  });

  it("тур упізнається за своїм повідомленням і не змішується зі звичайною Мадейрою", () => {
    expect(namedTour(HELLO)?.key).toBe("shoptenko");
    expect(namedTour("Цікавить жіночий ретрит на Мадейрі")?.key).toBe("shoptenko");
    expect(namedTour("Хочу на Мадейру в лютому")).toBeNull();
    expect(countriesIn(HELLO)).toEqual(["shoptenko"]);
    expect(sameCountry("Мадейра", "Мадейра з Оленою Шоптенко")).toBe(false);
  });

  it("повідомлення в Telegram одразу ставить напрямок і заїзд; далі «Мадейра» їх не змінює", async () => {
    const c = await tg("Тетяна", HELLO, ago(30));
    const d = await deal(c);
    expect([d.directionId, d.departureId]).toEqual([(await dir("madeira_shoptenko")).id, (await shoptenko()).id]);
    await tg("Тетяна", "Скільки коштує Мадейра?", ago(20));
    await tg("Тетяна", "Вартість туру на Мадейру 3300 €", ago(10), true);
    expect((await deal(c)).directionId).toBe(d.directionId);
  });

  it("звичайна Мадейра лишається собою", async () => {
    const c = await tg("Оля", "Доброго дня! Цікавить тур на Мадейру", ago(30));
    const d = await deal(c);
    expect([d.directionId, d.departureId]).toEqual([(await dir("madeira")).id, null]);
  });

  it("угода вже була з «Мадейрою» - тур з власною назвою уточнює її; вибір менеджера після повідомлення не чіпаємо", async () => {
    const c = await tg("Ірина", "Цікавить Мадейра", ago(60));
    expect((await deal(c)).directionId).toBe((await dir("madeira")).id);
    await tg("Ірина", HELLO, ago(50));
    expect((await deal(c)).directionId).toBe((await dir("madeira_shoptenko")).id);
    const u = await createUser(db, { userId: null }, { login: "olga", fullName: "Ольга", roleCode: "sales", password: "Password1234" });
    await updateDeal(db, { userId: u.id }, (await deal(c)).id, { directionId: (await dir("peru")).id, departureId: null });
    await tg("Ірина", "Дякую!", ago(5));
    const d = await deal(c);
    expect([d.directionId, d.departureId]).toEqual([(await dir("peru")).id, null]);
  });

  it("старі угоди, зокрема закриті, отримують тур одним проходом", async () => {
    const asked = await tg("Стара", HELLO, ago(9000)), closed = await tg("Закрита", HELLO, ago(8000)), offered = await tg("Їй запропонували", "Добрий день", ago(7000));
    await tg("Їй запропонували", "Є жіночий ретрит на Мадейрі з Оленою Шоптенко, 21-27 лютого", ago(6990), true);
    const other = await tg("Інша", "Цікавить Мадейра", ago(7000));
    const madeira = (await dir("madeira")).id, mine = (await dir("madeira_shoptenko")).id, dep = (await shoptenko()).id;
    // Так ці угоди лежали до появи туру
    for (const c of [asked, closed, offered]) await db.update(schema.deals).set({ directionId: madeira, departureId: null, title: "Клієнт · Мадейра" }).where(eq(schema.deals.clientId, c));
    await db.update(schema.deals).set({ status: "lost" }).where(eq(schema.deals.clientId, closed));
    await saveState(db, "tours", { done: [] });
    expect(await runTourBackfill(db)).toBe(3);
    for (const c of [asked, closed, offered]) { const d = await deal(c); expect([d.directionId, d.departureId, d.title]).toEqual([mine, dep, "Клієнт · Мадейра з Оленою Шоптенко"]); }
    expect((await deal(other)).directionId).toBe(madeira);
    expect(await runTourBackfill(db)).toBe(0);
  });
});

describe("таблиця бронювань і заїзд, якого в ній немає", () => {
  const sheets = (rows: string[][]) => ({ "Тури": [["№", "Напрямок", "Початок", "Завершення", "Ліміт", "Вартість, €", "Статус"], ...rows] }) as never;
  it("завантаження таблиці не прибирає заїзд; рядок «Мадейра» на цю дату доповнює його, а не дублює", async () => {
    const id = (await shoptenko()).id;
    await importBookingSheet(db, SYSTEM, sheets([["1", "Перу", "2027-05-13", "2027-05-23", "10", "2600", "Набір"]]));
    expect((await shoptenko()).status).toBe("Набір");
    await importBookingSheet(db, SYSTEM, sheets([["1", "Перу", "2027-05-13", "2027-05-23", "10", "2600", "Набір"], ["31", "Мадейра", "2027-02-21", "2027-02-27", "12", "3500", "Набір"]]));
    const d = await shoptenko();
    expect([d.id, d.title, d.seatLimit]).toEqual([id, "Мадейра з Оленою Шоптенко 21–27 лютого 2027", 12]);
    expect(await db.select().from(schema.departures).where(eq(schema.departures.startDate, "2027-02-21"))).toHaveLength(1);
  });
});

describe("запис 138: «Прийшов з Threads»", () => {
  it("кнопка ставить джерело, повторна - повертає те, що було; у звіті Threads окремо в органіці", async () => {
    const c = await tg("Тред", "Добрий день, цікавить Перу", ago(30));
    const was = await deal(c);
    const before = await dealTags(was.id);
    await db.transaction((tx) => setFromThreads(tx, { userId: null }, was.id, true));
    expect([(await deal(c)).inquiryType, await dealTags(was.id)]).toEqual(["threads", expect.arrayContaining(["threads"])]);
    // Автоматика джерело не змінює
    await tg("Тред", "А які дати?", ago(5));
    expect((await deal(c)).inquiryType).toBe("threads");
    const r = await marketingReport(db, ago(1440), ago(-60));
    expect(r.organic.threads).toBe(1);
    await db.transaction((tx) => setFromThreads(tx, { userId: null }, was.id, false));
    expect([(await deal(c)).inquiryType, await dealTags(was.id)]).toEqual([was.inquiryType, before]);
    expect(await db.select().from(schema.deals).where(and(eq(schema.deals.clientId, c), isNull(schema.deals.deletedAt)))).toHaveLength(1);
  });
});
