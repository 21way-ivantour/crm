import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import { SYSTEM } from "../src/domain/audit";
import { runPaymentReminders } from "../src/domain/automation";
import { addPayment, clientBookings, contractNameWins, importBookingSheet, lastSheetImport, type SheetRows } from "../src/domain/bookings";
import { createClient } from "../src/domain/clients";
import { TOOLS } from "../src/domain/mcp";
import { upcoming } from "../src/domain/signals";
import { departureStatus } from "../src/lib/zones";

const tour = (no: number, dir: string, start: string, end: string, closed = false) => ({ "№ виїзду": no, "Напрямок": dir, "Дата початку": start, "Дата завершення": end, "Ліміт місць": 8, "Вартість, €": 2600, "Закрити набір": closed, "Тур": `${dir} ${start}` });
/** Аркуш «Тури» - фільтр: закритих виїздів у ньому немає */
const shown = (t: ReturnType<typeof tour>) => ({ "№": t["№ виїзду"], "Напрямок": t["Напрямок"], "Початок": t["Дата початку"], "Завершення": t["Дата завершення"], "Ліміт": 8, "Вартість, €": 2600, "Закрито": false, "А": t["Тур"], "Статус": "Набір" });
const booking = (o: Record<string, unknown>) => ({ "№ договору": "101", "Дата договору": "01.12.2026", "П.І.Б туриста": "Іваненко Олена Петрівна", "Телефон": "+380671112233", "Телеграм": "@olena_tg", "Місць": 1, "Вартість, €": 2600, "Статус": "Очікує оплати", "Код клієнта": "К0001", "Код запису": "Р00001", ...o });
const sheets = (tours: ReturnType<typeof tour>[], rows: Record<string, unknown>[]): SheetRows => ({ "Довідники": tours, "Тури": tours.filter((t) => !t["Закрити набір"]).map(shown), "Бронювання": rows });
const depOf = async (code: string) => (await db.select().from(schema.departures).where(eq(schema.departures.code, code)))[0];

describe("таблиця бронювань: закриті виїзди, імена, терміни (запис 149)", () => {
  it("виїзд із «Закрити набір» лишається зі своїми бронями, але лідам не пропонується", async () => {
    const peru = tour(1, "Перу", "13.05.2027", "23.05.2027"), norway = tour(2, "Норвегія", "14.06.2027", "21.06.2027");
    await importBookingSheet(db, SYSTEM, sheets([peru, norway], [booking({ "№ виїзду": 1 })]));
    const dep = (await depOf("1"))!;
    expect((await upcoming(db)).map((d) => d.id)).toContain(dep.id);

    const res = await importBookingSheet(db, SYSTEM, sheets([{ ...peru, "Закрити набір": true }, norway], [booking({ "№ виїзду": 1 })]));
    expect(res).toMatchObject({ departures: 2, departuresRemoved: 0, bookings: 1, mismatches: 0 });
    expect(await depOf("1")).toMatchObject({ id: dep.id, status: "Закритий" });
    const [b] = await db.select().from(schema.bookings);
    expect(b).toMatchObject({ departureId: dep.id, mismatch: null });
    expect((await upcoming(db)).map((d) => d.id)).not.toContain(dep.id);
    expect(await lastSheetImport(db)).toMatchObject({ bookings: 1, departures: 2 });
  });

  it("номера виїзду немає у файлі зовсім - бронь лишається на своєму виїзді й підсвічується", async () => {
    const peru = tour(1, "Перу", "13.05.2027", "23.05.2027"), norway = tour(2, "Норвегія", "14.06.2027", "21.06.2027");
    await importBookingSheet(db, SYSTEM, sheets([peru, norway], [booking({ "№ виїзду": 1 })]));
    const dep = (await depOf("1"))!;
    await importBookingSheet(db, SYSTEM, sheets([norway], [booking({ "№ виїзду": 1 })]));
    const [b] = await db.select().from(schema.bookings);
    expect(b!.departureId).toBe(dep.id);
    expect(b!.mismatch).toContain("Виїзду №1 немає в таблиці");
  });

  it("ПІБ з договору замість ніка чи робочої назви, але не замість іншої людини", async () => {
    for (const cur of [null, "@olena_tg", "olenochkaaa.i", "Olena", "Olena Ivanenko", "Олена", "Олена Мадейра Новий рік ( Ілона )", "Іваненко Олена"]) {
      expect([cur, contractNameWins(cur, "Іваненко Олена Петрівна")]).toEqual([cur, true]);
    }
    for (const cur of ["Іваненко Олена Петрівна", "Олена Іваненко-Коваль", "Коваль Марина"]) {
      expect([cur, contractNameWins(cur, "Іваненко Олена Петрівна")]).toEqual([cur, false]);
    }
    expect(contractNameWins("Іваненко Олена Петрівна", "Іваненко Олена")).toBe(false);
    const c = await createClient(db, SYSTEM, { displayName: "Олена Перу 13-23", phone: "+380671112233", origin: "manual" });
    await db.update(schema.clients).set({ customFields: { instagram: "-" } }).where(eq(schema.clients.id, c.id));
    await importBookingSheet(db, SYSTEM, sheets([tour(1, "Перу", "13.05.2027", "23.05.2027")], [booking({ "№ виїзду": 1 })]));
    const after = (await db.query.clients.findFirst({ where: eq(schema.clients.id, c.id) }))!;
    expect(after.displayName).toBe("Іваненко Олена Петрівна");
    expect(after.customFields).toEqual({ sheetClientId: "К0001", telegram: "@olena_tg" });
  });

  it("статус виїзду - на сьогодні, а не на день завантаження таблиці", () => {
    const d = { startDate: "2026-12-28", seatLimit: 8, status: "Набір" };
    expect(departureStatus(d, 5, "2026-12-25")).toBe("Набір");
    expect(departureStatus(d, 8, "2026-12-25")).toBe("Повний");
    expect(departureStatus(d, 5, "2026-12-29")).toBe("Відбувся");
    expect(departureStatus({ ...d, status: "Закритий" }, 8, "2026-12-25")).toBe("Закритий");
    expect(departureStatus({ ...d, status: "Повний" }, 7, "2026-12-25")).toBe("Набір");
  });

  it("оплачена бронь без «оплатити до»; після терміну - «Прострочено»; Claude бачить ті самі гроші, що й екран", async () => {
    await importBookingSheet(db, SYSTEM, sheets([tour(1, "Перу", "13.05.2027", "23.05.2027")], [
      booking({ "№ виїзду": 1, "Дата наступного": "13.04.2027", "Аванс факт, €": 600, "Аванс коли": "01.12.2026", "Сплачено, €": 600 }),
      booking({ "№ виїзду": 1, "№ договору": "102", "П.І.Б туриста": "Коваль Марина", "Телефон": "+380672223344", "Телеграм": "-", "Код клієнта": "К0002", "Код запису": "Р00002", "Відміна": true,
        "Аванс факт, €": 500, "Аванс коли": "01.12.2026", "Сплачено, €": 500 }),
    ]));
    const one = async () => (await db.select().from(schema.bookings).where(eq(schema.bookings.externalKey, "Р00001")))[0]!;
    await runPaymentReminders(db, new Date("2027-04-10T10:00:00Z"));
    expect((await one()).status).toBe("Очікує оплати");
    await runPaymentReminders(db, new Date("2027-04-14T10:00:00Z"));
    const b = await one();
    expect(b.status).toBe("Прострочено");
    await addPayment(db, SYSTEM, b.id, { paidAt: "2027-04-14", amountEur: "2200", type: "Повна оплата" });
    await addPayment(db, SYSTEM, b.id, { paidAt: "2027-04-15", amountEur: "200", type: "Повернення" });
    expect((await clientBookings(db, b.clientId))[0]).toMatchObject({ status: "Оплачено", dueDate: null, paidEur: "2600.00" });
    const list = await TOOLS.find((t) => t.name === "list_departures")!.run(db, { upcoming_only: false }) as { paid_eur: number; expected_eur: number; booked: number; title: string }[];
    expect(list.find((d) => d.title.startsWith("Перу 13.05"))).toMatchObject({ booked: 1, paid_eur: 2600, expected_eur: 0 });
  });
});
