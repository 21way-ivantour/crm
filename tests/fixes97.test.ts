import { describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { db, schema } from "../src/db/client";
import { ingest } from "../src/domain/ingest";
import { enrollDeal } from "../src/domain/enroll";
import { extraDaysOf, runPaymentReminders, runProductAutomation } from "../src/domain/automation";
import { dealFilterConds } from "../src/domain/filters";
import { createClient, mergeClients, resolveDuplicate } from "../src/domain/clients";
import { addDocuments, listDocuments } from "../src/domain/documents";
import { getPipelinesWithStages } from "../src/domain/deals";
import { readPassport } from "../src/domain/workspace";
import { mapStatus } from "../src/domain/kommo";
import { createUser } from "../src/domain/auth";
import { countryByPhone } from "../src/lib/country";
import { zoneOf } from "../src/lib/zones";
import { LocalStorage, setStorage } from "../src/lib/storage";
import { dealsOf, igMessage } from "./helpers";

async function admin() {
  const u = await createUser(db, { userId: null }, { login: `a${Math.random().toString(36).slice(2, 7)}`, fullName: "Адмін", roleCode: "admin", password: "Password1234" });
  return { userId: u.id };
}
async function futureDeparture(start = "2027-06-10", end = "2027-06-17") {
  const dep = (await db.query.departures.findFirst())!;
  await db.update(schema.departures).set({ startDate: start, endDate: end, priceEur: "2000", advanceEur: "600", seatLimit: 10 }).where(eq(schema.departures.id, dep.id));
  return dep.id;
}
const stageOf = async (dealId: string) => (await db.select({ p: schema.pipelines.code, s: schema.stages.code, n: schema.stages.name }).from(schema.deals)
  .innerJoin(schema.stages, eq(schema.stages.id, schema.deals.stageId)).innerJoin(schema.pipelines, eq(schema.pipelines.id, schema.deals.pipelineId))
  .where(eq(schema.deals.id, dealId)))[0]!;

describe("записи 97-107", () => {
  it("воронки: «Продажі» до консультації і «База клієнтів», «Продукт» Оплата → В турі → Відгук, повторні - один етап; індивідуальні й B2B прибрано", async () => {
    const ps = await getPipelinesWithStages(db, {});
    const names = (code: string) => ps.find((p) => p.code === code)!.stages.filter((s) => s.kind === "open").map((s) => s.name);
    expect(names("main")).toEqual(["Підписався", "Нове звернення", "В роботі", "Кваліфікація", "Переписка / консультація", "Сплячі", "База клієнтів"]);
    expect(names("product")).toEqual(["Оплата", "В турі", "Відгук"]);
    expect(names("retention")).toEqual(["База клієнтів"]);
    expect(ps.map((p) => p.code)).not.toContain("individual");
    expect(ps.map((p) => p.code)).not.toContain("b2b");
    expect(mapStatus({ name: "Думає" } as never, 1).stage).toBe("followup");
    expect(mapStatus({ name: "Підписання договору" } as never, 1).stage).toBe("followup");
  });

  it("«Внести дані клієнта й оплату»: лід стає клієнтом, угода в «Продукт / Оплата», бронь з планом, паспорт зашифровано", async () => {
    const a = await admin();
    const r = await ingest(igMessage({ user: "en1", name: "Олена" }));
    const [d] = await dealsOf(r.clientId!);
    const depId = await futureDeparture();
    await enrollDeal(db, a, d!.d.id, {
      departureId: depId, firstName: "Олена", lastName: "Коваль", birthDate: "1990-04-02", phone: "+380671112233", country: "Україна",
      passport: { series: "FA", number: "123456", validUntil: "2030-01-01" }, priceEur: "2000",
      plan: { advance: { amount: 600, due: "2027-01-10" }, final: { amount: 1400, due: "2027-05-10" } },
      advance: { amountEur: "600", paidAt: "2027-01-05" },
    }, { passport: true });
    expect(await stageOf(d!.d.id)).toMatchObject({ p: "product", s: "booking", n: "Оплата" });
    const deal = await db.query.deals.findFirst({ where: eq(schema.deals.id, d!.d.id) });
    expect(deal!.advancePaidAt).not.toBeNull();
    expect(deal!.departureId).toBe(depId);
    const c = await db.query.clients.findFirst({ where: eq(schema.clients.id, r.clientId!) });
    expect(c).toMatchObject({ lastName: "Коваль", country: "Україна", primaryPhone: "+380671112233" });
    expect(c!.customerSince).not.toBeNull();
    expect(readPassport(c!.customFields)).toMatchObject({ series: "FA", number: "123456" });
    const bs = await db.select().from(schema.bookings).where(eq(schema.bookings.dealId, d!.d.id));
    expect(bs).toHaveLength(1);
    expect(bs[0]).toMatchObject({ priceEur: "2000.00", dueDate: "2027-05-10", role: "Сам" });
    expect(bs[0]!.plan?.final?.amount).toBe(1400);
  });

  it("без авансу форма теж переносить угоду в «Продукт / Оплата», але людина ще не клієнт", async () => {
    const a = await admin();
    const r = await ingest(igMessage({ user: "en2" }));
    const [d] = await dealsOf(r.clientId!);
    await enrollDeal(db, a, d!.d.id, { departureId: await futureDeparture() }, { passport: false });
    expect((await stageOf(d!.d.id)).p).toBe("product");
    const c = await db.query.clients.findFirst({ where: eq(schema.clients.id, r.clientId!) });
    expect(c!.customerSince).toBeNull();
  });

  it("нагадування про оплату: за 3 дні до терміну і при простроченні, сплачене не нагадується, без повторів", async () => {
    const a = await admin();
    const r = await ingest(igMessage({ user: "pay1" }));
    const [d] = await dealsOf(r.clientId!);
    const now = new Date("2027-03-10T09:00:00Z");
    await enrollDeal(db, a, d!.d.id, {
      departureId: await futureDeparture(), priceEur: "2000",
      plan: { advance: { amount: 600, due: "2027-03-01" }, second: { amount: 700, due: "2027-03-12" }, final: { amount: 700, due: "2027-03-05" } },
      advance: { amountEur: "600", paidAt: "2027-03-01" },
    }, { passport: false });
    await db.update(schema.bookings).set({ status: "Очікує оплати" }).where(eq(schema.bookings.dealId, d!.d.id));
    expect(await runPaymentReminders(db, now)).toBe(2);
    expect(await runPaymentReminders(db, now)).toBe(0);
    const t = await db.select().from(schema.tasks).where(eq(schema.tasks.dealId, d!.d.id));
    const titles = t.filter((x) => x.kind === "auto_payment").map((x) => x.title).sort();
    expect(titles[0]).toMatch(/^Нагадати про оплату: 2-й платіж 700/);
    expect(titles[1]).toMatch(/^Прострочено фінальний платіж 700/);
  });

  it("автоматика туру: дві задачі консьєржу, «Відгук» наступного дня після туру з додатковими днями броні", async () => {
    const a = await admin();
    const r = await ingest(igMessage({ user: "tour1" }));
    const [d] = await dealsOf(r.clientId!);
    await enrollDeal(db, a, d!.d.id, { departureId: await futureDeparture("2027-01-10", "2027-01-17"), advance: { amountEur: "600", paidAt: "2027-01-01" } }, { passport: false });
    await db.update(schema.bookings).set({ extraDays: "+3" }).where(eq(schema.bookings.dealId, d!.d.id));
    expect(extraDaysOf("+3 дні")).toBe(3);
    await runProductAutomation(db, new Date("2027-01-10T08:00:00Z"));
    expect((await stageOf(d!.d.id)).s).toBe("on_tour");
    await runProductAutomation(db, new Date("2027-01-20T08:00:00Z"));
    expect((await stageOf(d!.d.id)).s).toBe("on_tour");
    await runProductAutomation(db, new Date("2027-01-21T08:00:00Z"));
    expect((await stageOf(d!.d.id)).s).toBe("review");
    const tasks = await db.select().from(schema.tasks).where(eq(schema.tasks.dealId, d!.d.id));
    expect(tasks.filter((t) => t.kind === "auto_concierge")).toHaveLength(2);
    expect(tasks.some((t) => t.kind === "auto_review")).toBe(true);
  });

  it("швидкий фільтр переписки: сьогодні писав клієнт / за 7 днів", async () => {
    const r1 = await ingest(igMessage({ user: "act1", text: "Сьогодні" }));
    const r2 = await ingest(igMessage({ user: "act2", text: "Давно", at: new Date(Date.now() - 10 * 86400_000) }));
    const ids = async (activity: "today" | "7d" | "14d") => (await db.select({ c: schema.deals.clientId }).from(schema.deals)
      .innerJoin(schema.clients, eq(schema.clients.id, schema.deals.clientId)).where(and(...dealFilterConds({ activity })))).map((x) => x.c);
    expect(await ids("today")).toEqual([r1.clientId]);
    expect(await ids("7d")).toEqual([r1.clientId]);
    expect((await ids("14d")).sort()).toEqual([r1.clientId, r2.clientId].sort());
  });

  it("дублі масово: обʼєднання ланцюжком і «не обʼєднувати»", async () => {
    const a = await admin();
    const x = await createClient(db, a, { displayName: "Ірина", origin: "manual" });
    const y = await createClient(db, a, { displayName: "Ірина К", origin: "manual" });
    const z = await createClient(db, a, { displayName: "Ірина Коваль", origin: "manual" });
    const w = await createClient(db, a, { displayName: "Інша", origin: "manual" });
    const [p1] = await db.insert(schema.duplicateSuggestions).values({ clientA: x.id, clientB: y.id, reason: "тест" }).returning();
    const [p2] = await db.insert(schema.duplicateSuggestions).values({ clientA: y.id, clientB: z.id, reason: "тест" }).returning();
    const [p3] = await db.insert(schema.duplicateSuggestions).values({ clientA: x.id, clientB: w.id, reason: "тест" }).returning();
    for (const id of [p1!.id, p2!.id]) await db.transaction((tx) => resolveDuplicate(tx, a, id, "merge"));
    expect(await db.transaction((tx) => resolveDuplicate(tx, a, p3!.id, "dismiss"))).toBe("dismissed");
    const merged = await db.select().from(schema.clients).where(sql`${schema.clients.mergedIntoId} = ${x.id}`);
    expect(merged.map((c) => c.id).sort()).toEqual([y.id, z.id].sort());
    expect((await db.query.clients.findFirst({ where: eq(schema.clients.id, w.id) }))!.mergedIntoId).toBeNull();
  });

  it("документи клієнта зберігаються і переїжджають при обʼєднанні", async () => {
    setStorage(new LocalStorage(mkdtempSync(path.join(tmpdir(), "crm-docs-"))));
    const a = await admin();
    const x = await createClient(db, a, { displayName: "Петро", origin: "manual" });
    const y = await createClient(db, a, { displayName: "Петро 2", origin: "manual" });
    await addDocuments(db, a, y.id, { category: "Паспорт", dealId: null, files: [{ data: Buffer.from("%PDF-1.4"), name: "pass.pdf", type: "application/pdf" }] });
    await expect(addDocuments(db, a, y.id, { category: "Інше", dealId: null, files: [{ data: Buffer.from("x"), name: "a.exe", type: "application/x-msdownload" }] })).rejects.toThrow(/можна фото/);
    await mergeClients(db, a, x.id, y.id, "Вручну");
    const docs = await listDocuments(db, x.id);
    expect(docs).toHaveLength(1);
    expect(docs[0]).toMatchObject({ category: "Паспорт", fileName: "pass.pdf" });
  });

  it("країна за телефоном і зони заповнення виїзду", () => {
    expect(countryByPhone("+380 67 111 22 33")).toBe("Україна");
    expect(countryByPhone("+373 69 123 456")).toBe("Молдова");
    expect(countryByPhone("+48 501 234 567")).toBe("Польща");
    expect(countryByPhone("0671112233")).toBe("Україна");
    expect(countryByPhone("123")).toBeNull();
    const today = "2027-01-01";
    expect(zoneOf({ startDate: "2026-12-01", seatLimit: 10, status: null }, 2, today)).toBe("grey");
    expect(zoneOf({ startDate: "2027-03-01", seatLimit: 10, status: null }, 10, today)).toBe("green");
    expect(zoneOf({ startDate: "2027-03-01", seatLimit: 10, status: null }, 7, today)).toBe("yellow");
    expect(zoneOf({ startDate: "2027-03-01", seatLimit: 10, status: null }, 3, today)).toBe("red");
  });
});
