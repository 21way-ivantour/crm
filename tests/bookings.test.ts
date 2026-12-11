import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import ExcelJS from "exceljs";
import { db, schema } from "../src/db/client";
import { SYSTEM } from "../src/domain/audit";
import { addPayment, clientBookings, departureMoney, importBookingSheet, parseDay, parseMoney, readWorkbook, updateBooking } from "../src/domain/bookings";

async function workbook() {
  const wb = new ExcelJS.Workbook();
  const add = (name: string, head: string[], rows: unknown[][]) => { const ws = wb.addWorksheet(name); ws.addRow(head); rows.forEach((r) => ws.addRow(r)); };
  add("Тури", ["№ виїзду", "Напрямок", "Дата початку", "Дата завершення", "Ліміт місць", "Вартість, €", "Аванс, €", "Повна оплата за N днів", "Закрито", "Тур", "Статус"],
    [["T-01", "Грузія", "03.03.2027", "10.03.2027", 16, "1 590,00 €", "300,00 €", 30, false, "Грузія весна 2027", "Набір"]]);
  add("Клієнти", ["ID клієнта", "П.І.Б", "Телефон", "Телеграм", "Instagram", "Дата першого контакту"],
    [["C-1", "Іваненко Олена", "+380 67 111 22 33", "@olena_tg", "@olena_ig", "01.12.2026"]]);
  add("Бронювання", ["№ договору", "Дата договору", "№ виїзду", "П.І.Б туриста", "Телефон", "ID клієнта", "Менеджер", "Статус", "Вартість, €", "Дедлайн оплати"],
    [["101", "05.12.2026", "T-01", "Іваненко Олена", "+380671112233", "C-1", "Анна Ткачук", "Аванс", "1 590,00 €", "01.02.2027"]]);
  add("Платежі", ["ID платежу", "№ договору", "Дата платежу", "Сума, €", "Тип платежу", "Рахунок"],
    [["P-1", "101", "05.12.2026", "300,00 €", "Аванс", "ФОП"]]);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe("таблиця бронювань і оплати (записи 53-54)", () => {
  it("гроші й дати з таблиці", () => {
    expect(parseMoney("1 590,00 €")).toBe("1590.00");
    expect(parseMoney(300)).toBe("300.00");
    expect(parseMoney("")).toBeNull();
    expect(parseDay("03.03.2027")).toBe("2027-03-03");
    expect(parseDay("2027-03-03")).toBe("2027-03-03");
  });

  it("імпорт створює виїзд, клієнта, бронь, оплату й угоду у «Продукт»; повторний імпорт не дублює", async () => {
    const sheets = await readWorkbook(await workbook());
    const s1 = await importBookingSheet(db, SYSTEM, sheets);
    expect(s1).toMatchObject({ departures: 1, clients: 1, bookings: 1, payments: 1, deals: 1 });
    const s2 = await importBookingSheet(db, SYSTEM, sheets);
    expect(s2.deals).toBe(0);
    expect(await db.select().from(schema.bookings)).toHaveLength(1);
    expect(await db.select().from(schema.payments)).toHaveLength(1);
    const [client] = await db.select().from(schema.clients);
    expect(client!.displayName).toBe("Іваненко Олена");
    expect(client!.customerSince).not.toBeNull();
    const [b] = await clientBookings(db, client!.id);
    expect(b).toMatchObject({ paidEur: "300.00", balanceEur: "1290.00", status: "Аванс", departureTitle: "Грузія весна 2027" });
    const deal = await db.query.deals.findFirst({ where: eq(schema.deals.id, b!.dealId!) });
    expect(deal!.advancePaidAt).not.toBeNull();
  });

  it("доплата до повної суми ставить «Оплачено», відміна вимагає причину", async () => {
    await importBookingSheet(db, SYSTEM, await readWorkbook(await workbook()));
    const [bk] = await db.select().from(schema.bookings);
    await addPayment(db, SYSTEM, bk!.id, { paidAt: "2027-01-10", amountEur: "1290.00", type: "2 оплата" });
    expect((await db.query.bookings.findFirst({ where: eq(schema.bookings.id, bk!.id) }))!.status).toBe("Оплачено");
    const [m] = await departureMoney(db);
    expect(Number(m!.paid)).toBe(1590);
    expect(Number(m!.expected)).toBe(0);
    await expect(updateBooking(db, SYSTEM, bk!.id, { status: "Відміна" })).rejects.toThrow();
    await updateBooking(db, SYSTEM, bk!.id, { status: "Відміна", cancelReason: "Хвороба" });
    expect((await departureMoney(db))[0]!.booked).toBe(0);
  });
});
