import { describe, expect, it } from "vitest";
import { and, eq, isNull, sql } from "drizzle-orm";
import ExcelJS from "exceljs";
import { db, schema } from "../src/db/client";
import { SYSTEM } from "../src/domain/audit";
import { addPayment, importBookingSheet, readWorkbook } from "../src/domain/bookings";
import { clientFilterConds } from "../src/domain/filters";
import { ingest } from "../src/domain/ingest";
import { can, DEFAULT_ROLES, permissionsSchema } from "../src/lib/permissions";
import { igMessage } from "./helpers";

/** Таблиця з одним виїздом; history - історія оплат Олени; marko - чи є рядок Марка */
async function sheet(o: { history: string; marko?: boolean }) {
  const wb = new ExcelJS.Workbook();
  const add = (name: string, head: string[], rows: unknown[][]) => { const ws = wb.addWorksheet(name); ws.addRow(head); rows.forEach((r) => ws.addRow(r)); };
  add("Тури", ["№", "Напрямок", "Початок", "Завершення", "Ліміт", "Вартість, €", "Закрито", "А"], [
    [1, "Перу", new Date("2027-10-19"), new Date("2027-10-29"), 10, 2600, false, "Перу 19–29 жовтня 2027"],
  ]);
  add("Клієнти", ["Код клієнта", "Телефон", "П.І.Б"], [["К0001", "+380671112233", "Іваненко Олена"], ["К0002", "+380679998877", "Петренко Марко"]]);
  const head = ["№ договору", "Дата договору", "№ виїзду", "П.І.Б туриста", "Телефон", "Місць", "Вартість, €", "Статус", "Історія оплат", "Код клієнта", "Код запису"];
  const rows: unknown[][] = [["101", new Date("2026-12-05"), 1, "Іваненко Олена", "+380671112233", 1, 2600, "Очікує оплати", o.history, "К0001", "Р00001"]];
  if (o.marko) rows.push(["102", new Date("2026-12-10"), 1, "Петренко Марко", "+380679998877", 1, 2500, "Очікує оплати", "10.12.2026 · Аванс · +600 €", "К0002", "Р00002"]);
  add("Бронювання", head, rows);
  return readWorkbook(Buffer.from(await wb.xlsx.writeBuffer()));
}

describe("записи 108-119", () => {
  it("110: таблиця головніша; оплата з CRM, якої немає в таблиці, підсвічується; та сама оплата в таблиці не задвоюється", async () => {
    await importBookingSheet(db, SYSTEM, await sheet({ history: "05.12.2026 · Аванс · +600 €" }));
    const b = (await db.query.bookings.findFirst({ where: eq(schema.bookings.externalKey, "Р00001") }))!;
    await addPayment(db, SYSTEM, b.id, { paidAt: "2026-12-12", amountEur: "1000.00", type: "2 оплата" });
    // Менеджер вніс у CRM, а в таблицю ще ні
    const s1 = await importBookingSheet(db, SYSTEM, await sheet({ history: "05.12.2026 · Аванс · +600 €" }));
    expect(s1.mismatches).toBe(1);
    const flagged = await db.select().from(schema.payments).where(eq(schema.payments.bookingId, b.id));
    expect(flagged.find((p) => p.amountEur === "1000.00")?.mismatch).toBe("Немає в таблиці");
    expect((await db.query.bookings.findFirst({ where: eq(schema.bookings.id, b.id) }))!.mismatch).toContain("1000 €");
    // Тепер у таблиці теж (дата трохи інша) - одна оплата, розбіжність знята
    const s2 = await importBookingSheet(db, SYSTEM, await sheet({ history: "05.12.2026 · Аванс · +600 € | 13.12.2026 · 2-й платіж · +1 000 €" }));
    expect(s2.mismatches).toBe(0);
    const pays = await db.select().from(schema.payments).where(eq(schema.payments.bookingId, b.id));
    expect(pays).toHaveLength(2);
    expect(pays.every((p) => p.externalId?.startsWith("sheet:") && !p.mismatch)).toBe(true);
    expect(pays.find((p) => p.amountEur === "1000.00")?.paidAt).toBe("2026-12-13");
  });

  it("110: бронь, заведена в CRM, зіставляється з бронню таблиці за людиною і виїздом", async () => {
    await importBookingSheet(db, SYSTEM, await sheet({ history: "05.12.2026 · Аванс · +600 €" }));
    const dep = (await db.query.departures.findFirst())!;
    const marko = (await db.query.clients.findFirst({ where: eq(schema.clients.displayName, "Петренко Марко") }))!;
    const [crm] = await db.insert(schema.bookings).values({ contractNo: "102", clientId: marko.id, departureId: dep.id, status: "Очікує оплати", priceEur: "2600.00" }).returning();
    await addPayment(db, SYSTEM, crm!.id, { paidAt: "2026-12-10", amountEur: "600.00", type: "Аванс" });
    const s1 = await importBookingSheet(db, SYSTEM, await sheet({ history: "05.12.2026 · Аванс · +600 €" }));
    expect((await db.query.bookings.findFirst({ where: eq(schema.bookings.id, crm!.id) }))!.mismatch).toBe("Броні немає в таблиці");
    expect(s1.mismatches).toBeGreaterThanOrEqual(1);
    const s2 = await importBookingSheet(db, SYSTEM, await sheet({ history: "05.12.2026 · Аванс · +600 €", marko: true }));
    expect(s2.matchedFromCrm).toBe(1);
    const all = await db.select().from(schema.bookings).where(eq(schema.bookings.clientId, marko.id));
    expect(all).toHaveLength(1);
    expect(all[0]!.externalKey).toBe("Р00002");
    expect(all[0]!.mismatch).toContain("Вартість у CRM була 2600 €, у таблиці 2500 €");
    const pays = await db.select().from(schema.payments).where(eq(schema.payments.bookingId, crm!.id));
    expect(pays).toHaveLength(1);
  });

  it("115: кластери шукають серед усіх людей, а «Клієнти» - лише серед тих, хто вніс аванс", async () => {
    await ingest(igMessage({ user: "lead1", text: "Привіт" }));
    const count = async (customersDefault: boolean, f = {}) => (await db.select({ n: sql<number>`count(*)::int` }).from(schema.clients)
      .where(and(isNull(schema.clients.deletedAt), ...clientFilterConds(f, { customersDefault }))))[0]!.n;
    expect(await count(true)).toBe(0);
    expect(await count(false)).toBe(1);
    expect(await count(false, { customersOnly: true })).toBe(0);
    const stage = (await db.select().from(schema.deals))[0]!.stageId;
    expect(await count(false, { stageIds: [stage] })).toBe(1);
  });

  it("116: ролі-пресети - маркетолог читає переписку, але не пише; таргетолог лише аналітика; паспорти всі, крім таргетолога", () => {
    const p = (code: string) => permissionsSchema.parse(DEFAULT_ROLES.find((r) => r.code === code)!.permissions);
    expect(DEFAULT_ROLES.map((r) => r.code)).toEqual(["admin", "sales_head", "sales", "booking", "retention", "marketer", "targetolog"]);
    expect(can(p("marketer"), "chats", "view")).toBe(true);
    expect(can(p("marketer"), "chats", "create")).toBe(false);
    expect(can(p("booking"), "chats", "create")).toBe(true);
    expect(can(p("booking"), "deals", "edit")).toBe(true);
    expect(can(p("retention"), "departures", "view")).toBe(true);
    expect(can(p("sales"), "clients", "edit")).toBe(true);
    expect(can(p("targetolog"), "deals", "view")).toBe(false);
    expect(can(p("targetolog"), "chats", "view")).toBe(false);
    expect(can(p("targetolog"), "analytics", "view")).toBe(true);
    for (const code of ["admin", "sales_head", "sales", "booking", "retention", "marketer"]) expect(p(code).sensitive.passport).toBe(true);
    expect(p("targetolog").sensitive.passport).toBe(false);
  });
});
