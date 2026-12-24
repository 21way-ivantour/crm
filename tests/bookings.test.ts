import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import ExcelJS from "exceljs";
import { db, schema } from "../src/db/client";
import { SYSTEM } from "../src/domain/audit";
import { addPayment, clientBookings, departureMoney, importBookingSheet, nickOf, parseDay, parseMoney, parsePayHistory, readWorkbook, updateBooking } from "../src/domain/bookings";

/** Робочий формат таблиці Михаила (11.12): «Тури» з №/Початок/Ліміт/А, оплати всередині броні */
async function workbook(o: { cancelSecond?: boolean } = {}) {
  const wb = new ExcelJS.Workbook();
  const add = (name: string, head: string[], rows: unknown[][]) => { const ws = wb.addWorksheet(name); ws.addRow(head); rows.forEach((r) => ws.addRow(r)); };
  add("Тури", ["№", "Напрямок", "Початок", "Завершення", "Ліміт", "Вартість, €", "Закрито", "А", "Заброньовано місць", "Статус"], [
    [1, "Перу", new Date("2027-10-19"), new Date("2027-10-29"), 10, 2600, false, "Перу 19–29 жовтня 2027", 2, "Набір"],
    [6, "Мадейра Новий Рік", new Date("2027-12-28"), new Date("2028-01-04"), 8, 1890, false, "Мадейра Новий Рік 28 грудня 2027", 0, "Набір"],
  ]);
  add("Клієнти", ["Код клієнта", "Телефон", "П.І.Б", "Дата народження", "Телеграм", "WhatsApp", "Instagram", "Перший контакт"], [
    ["К0001", "+380671112233", "Іваненко Олена", new Date("1990-05-01"), "@olena_tg", "-", "https://www.instagram.com/olena.ig?x=1", new Date("2026-12-01")],
    ["К0002", "+380671112233", "Іваненко Марко", null, "-", "-", "-", new Date("2026-12-01")],
  ]);
  add("Бронювання", ["№ договору", "Дата договору", "№ виїзду", "П.І.Б туриста", "Телефон", "Телеграм", "Instagram", "Менеджер", "Рахунок", "Місць", "Вартість, €",
    "Аванс факт, €", "Аванс коли", "2-й факт, €", "2-й коли", "Сплачено, €", "Статус", "Відміна", "Історія оплат", "Код клієнта", "Код запису", "Код дорослого"], [
    ["101", new Date("2026-12-05"), 1, "Іваненко Олена", "+380671112233", "@olena_tg", "-", "Анна Ткачук", "ФОП Решетник Іван", 1, 2600, 600, new Date("2026-12-05"), 1000, new Date("2026-12-09"), 1600, "Очікує оплати", false,
      "05.12.2026 · Аванс · +600 € | 07.12.2026 · 2-й платіж · +400 € · - | 09.12.2026 · 2-й платіж · +600 € · -", "К0001", "Р00001", null],
    ["101", new Date("2026-12-05"), 1, "Іваненко Марко", "+380671112233", "-", "-", "Анна Ткачук", "ФОП Решетник Іван", 1, 0, null, null, null, null, 0, "Дитина", !!o.cancelSecond, null, "К0002", "Р00002", "Р00001"],
  ]);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe("таблиця бронювань і оплати (записи 53-54)", () => {
  it("гроші, дати, ніки, історія оплат", () => {
    expect(parseMoney("1 590,00 €")).toBe("1590.00");
    expect(parseMoney(300)).toBe("300.00");
    expect(parseMoney("-")).toBeNull();
    expect(parseDay("03.03.2027")).toBe("2027-03-03");
    expect(parseDay(46084)).toBe("2026-03-03");
    expect(nickOf("https://www.instagram.com/alexandra_gorbulia?lqvp=1")).toBe("alexandra_gorbulia");
    expect(nickOf("+38068 422 62 65")).toBeNull();
    expect(nickOf("@Wind57")).toBe("wind57");
    expect(parsePayHistory("20.03.2026 · Аванс · +600 € | 24.06.2026 · 2-й платіж · +1 000 € · -")).toEqual([
      { paidAt: "2026-03-20", type: "Аванс", amountEur: "600.00" }, { paidAt: "2026-06-24", type: "2 оплата", amountEur: "1000.00" },
    ]);
  });

  it("виїзди беруться з таблиці за датою, а не за старим номером; місця, оплати й діти як у таблиці", async () => {
    // Старий довідник: під №1 і №6 інші тури
    const [old1] = await db.select().from(schema.departures).where(eq(schema.departures.code, "1"));
    expect(old1!.title).not.toContain("Перу 19–29 жовтня 2027");
    const sheets = await readWorkbook(await workbook());
    const s1 = await importBookingSheet(db, SYSTEM, sheets);
    expect(s1).toMatchObject({ departures: 2, bookings: 2, payments: 3 });
    // Заїзди, яких у таблиці немає (запис 139), лишаються
    const deps = (await db.select().from(schema.departures)).filter((d) => !d.code.startsWith("crm-"));
    expect(deps).toHaveLength(2);
    const peru = deps.find((d) => d.code === "1")!;
    expect(peru.title).toBe("Перу 19–29 жовтня 2027");
    const m = (await departureMoney(db)).find((x) => x.id === peru.id)!;
    expect(m.booked).toBe(2);
    expect(Number(m.paid)).toBe(1600);
    expect(Number(m.expected)).toBe(1000);

    // Два різні коди клієнтів з одним телефоном - дві людини
    const olena = (await db.select().from(schema.clients)).find((c) => c.displayName === "Іваненко Олена")!;
    expect((await db.select().from(schema.clients)).filter((c) => c.displayName.startsWith("Іваненко"))).toHaveLength(2);
    expect(olena.birthDate).toBe("1990-05-01");
    const [b] = await clientBookings(db, olena.id);
    expect(b).toMatchObject({ paidEur: "1600.00", balanceEur: "1000.00", status: "Очікує оплати" });
    expect(b!.payments).toHaveLength(3);

    // Що менеджер заповнив у CRM, повторне завантаження з порожніми клітинками не стирає
    const [first] = await db.select().from(schema.bookings);
    await db.update(schema.bookings).set({ accommodation: "з мамою", visaReceived: true, comment: "вегетаріанка" }).where(eq(schema.bookings.id, first!.id));
    // Повторне завантаження - без дублів; відміна в таблиці знімає місце
    const s2 = await importBookingSheet(db, SYSTEM, await readWorkbook(await workbook({ cancelSecond: true })));
    expect(s2.deals).toBe(0);
    expect(await db.select().from(schema.bookings)).toHaveLength(2);
    expect(await db.select().from(schema.payments)).toHaveLength(3);
    expect((await departureMoney(db)).find((x) => x.id === peru.id)!.booked).toBe(1);
    const kept = (await db.select().from(schema.bookings).where(eq(schema.bookings.id, first!.id)))[0]!;
    expect([kept.accommodation, kept.visaReceived, kept.comment]).toEqual(["з мамою", true, "вегетаріанка"]);
  });

  it("доплата до повної суми ставить «Оплачено», відміна вимагає причину", async () => {
    await importBookingSheet(db, SYSTEM, await readWorkbook(await workbook()));
    const bk = await db.query.bookings.findFirst({ where: eq(schema.bookings.externalKey, "Р00001") });
    await addPayment(db, SYSTEM, bk!.id, { paidAt: "2027-01-10", amountEur: "1000.00", type: "2 оплата" });
    expect((await db.query.bookings.findFirst({ where: eq(schema.bookings.id, bk!.id) }))!.status).toBe("Оплачено");
    await expect(updateBooking(db, SYSTEM, bk!.id, { status: "Відміна" })).rejects.toThrow();
    await updateBooking(db, SYSTEM, bk!.id, { status: "Відміна", cancelReason: "Хвороба" });
    const deal = await db.query.deals.findFirst({ where: eq(schema.deals.id, bk!.dealId!) });
    expect(deal!.advancePaidAt).not.toBeNull();
  });
});
