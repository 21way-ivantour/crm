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
    const dep = (await db.query.departures.findFirst({ where: sql`code not like 'crm-%'` }))!;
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

  it("112: шлях клієнта - скільки дійшло до кожного кроку і конверсія між кроками", async () => {
    const { clientPath } = await import("../src/domain/analytics");
    const { markAdvance, moveDeal } = await import("../src/domain/deals");
    const { stageId } = await import("../src/domain/refs");
    const ids: string[] = [];
    for (const u of ["p1", "p2", "p3", "p4"]) {
      const r = await ingest(igMessage({ user: u, text: "Привіт", id: `m-${u}` }));
      ids.push((await db.select().from(schema.deals).where(eq(schema.deals.clientId, r.clientId!)))[0]!.id);
    }
    await moveDeal(db, SYSTEM, ids[0]!, await stageId(db, "main", "qualification"), { reason: "manual" });
    await moveDeal(db, SYSTEM, ids[1]!, await stageId(db, "main", "qualification"), { reason: "manual" });
    await markAdvance(db, SYSTEM, ids[1]!, { amountEur: "600", paidAt: new Date() });
    const p = await clientPath(db, { from: new Date(Date.now() - 86400_000), to: new Date(Date.now() + 86400_000) });
    const by = Object.fromEntries(p.steps.map((s) => [s.code, s]));
    expect(p.total).toBe(4);
    expect(by.qualification!.reached).toBe(2);
    expect(by.qualification!.fromStart).toBe(50);
    expect(by.booking!.reached).toBe(1);
    expect(by.booking!.fromPrev).toBe(100);
    expect(by.on_tour!.reached).toBe(0);
  });

  it("108/113: гайд з ManyChat - людина за ніком, мітка «Гайд: країна», угода з напрямком; потім склеюється з перепискою", async () => {
    const { createGuide, handleGuideRequest, logGuideOpen, clientGuides, guideSlug } = await import("../src/domain/guides");
    expect(guideSlug("Ісландія")).toBe("islandiia");
    const dir = (await db.select().from(schema.directions))[0]!;
    const g = await createGuide(db, { country: "Ісландія", directionId: dir.id, file: { storageKey: "x.pdf", mime: "application/pdf", fileName: "g.pdf", sizeBytes: 10 } });
    const r = await db.transaction((tx) => handleGuideRequest(tx, { guide: "Ісландія", contactId: "777", username: "@Olena.Travel", name: "Олена" }));
    const tags = await db.execute(sql`select t.name from client_tags ct join tags t on t.id = ct.tag_id where ct.client_id = ${r.clientId}`) as unknown as { name: string }[];
    expect(tags.map((t) => t.name)).toContain("Гайд: Ісландія");
    const deal = (await db.query.deals.findFirst({ where: eq(schema.deals.id, r.dealId!) }))!;
    expect(deal.directionId).toBe(dir.id);
    // Повторний гайд тієї ж людини - без нової угоди
    const r2 = await db.transaction((tx) => handleGuideRequest(tx, { guide: g.slug, contactId: "777", username: "olena.travel" }));
    expect(r2.dealId).toBe(r.dealId);
    await logGuideOpen(db, g.id, "olena.travel", {});
    expect((await clientGuides(db, r.clientId)).map((e) => e.kind).sort()).toEqual(["opened", "sent", "sent"]);
    // Перше повідомлення з Instagram від того ж ніка - той самий клієнт
    const m = await ingest(igMessage({ user: "ig-olena", username: "olena.travel", text: "Дякую за гайд!", id: "m-guide" }));
    expect(m.clientId).toBe(r.clientId);
  });

  it("119: маленька копія превʼю - до 480 пікселів, WebP, зберігається один раз", async () => {
    const sharp = (await import("sharp")).default;
    const { storage } = await import("../src/lib/storage");
    const { ensurePreview } = await import("../src/domain/previews");
    const png = await sharp({ create: { width: 1080, height: 1080, channels: 3, background: { r: 0, g: 98, b: 91 } } }).png().toBuffer();
    const r = await ingest(igMessage({ user: "story-user", text: "Класна історія!", id: "m-story" }));
    const msg = (await db.select().from(schema.messages).where(eq(schema.messages.clientId, r.clientId!)))[0]!;
    await db.update(schema.messages).set({ meta: { story: "reply" } }).where(eq(schema.messages.id, msg.id));
    const [a] = await db.insert(schema.attachments).values({ messageId: msg.id, clientId: r.clientId, kind: "image", mime: "image/png", status: "stored",
      storageKey: await storage().put(png, { ext: "png" }) }).returning();
    const p = await ensurePreview(db, `att:${a!.id}`);
    expect(p.status).toBe("ok");
    expect(p.mime).toBe("image/webp");
    const meta = await sharp(await storage().get(p.storageKey!)).metadata();
    expect(meta.width).toBe(480);
    expect(p.sizeBytes!).toBeLessThan(60 * 1024);
    const again = await ensurePreview(db, `att:${a!.id}`);
    expect(again.storageKey).toBe(p.storageKey);
  });

  it("117: коннектор для Claude - список інструментів і кожен інструмент відповідає без помилок", async () => {
    const { mcpHandle } = await import("../src/domain/mcp");
    const r = await ingest(igMessage({ user: "mcp-user", username: "mcp.user", name: "Ірина", text: "Хочу в Ісландію у березні", id: "m-mcp" }));
    const init = await mcpHandle(db, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }) as any;
    expect(init.result.serverInfo.name).toBe("crm-21way");
    expect(await mcpHandle(db, { jsonrpc: "2.0", method: "notifications/initialized" })).toBeNull();
    const list = await mcpHandle(db, { jsonrpc: "2.0", id: 2, method: "tools/list" }) as any;
    const names: string[] = list.result.tools.map((t: any) => t.name);
    expect(names).toContain("get_deal");
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const res = await mcpHandle(db, { jsonrpc: "2.0", id: name, method: "tools/call", params: { name, arguments: args } }) as any;
      expect(res.result.isError, `${name}: ${res.result.content[0].text}`).toBe(false);
      return JSON.parse(res.result.content[0].text);
    };
    const deals = await call("search_deals", { query: "Ірина" });
    expect(deals[0].client_id).toBe(r.clientId);
    const full = await call("get_deal", { deal_id: deals[0].id });
    expect(full.messages.map((m: any) => m.text)).toContain("Хочу в Ісландію у березні");
    expect((await call("get_client", { query: "mcp.user" })).client.id).toBe(r.clientId);
    expect((await call("search_messages", { query: "Ісландію" })).length).toBe(1);
    for (const t of names.filter((x) => !["search_deals", "get_deal", "get_client", "search_messages", "who_to_invite"].includes(x))) await call(t);
    const [dep] = await db.select({ id: schema.departures.id }).from(schema.departures).limit(1);
    if (dep) await call("who_to_invite", { departure_id: dep.id });
  });
});
