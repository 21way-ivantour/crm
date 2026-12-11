/**
 * Броні й оплати (записи 43, 53, 54) - логіка таблиці «21° WAY · Бронювання та оплати» всередині CRM.
 * Бронь = місце туриста у виїзді за договором; оплати - аванс, 2 оплата, повна оплата, повернення.
 * Сплачено = сума оплат мінус повернення; залишок = вартість - сплачено; статус броні рахується сам
 * (Аванс → 2 оплата → Оплачено), «Відміна» ставиться вручну з причиною і утриманням.
 * Перша оплата робить людину клієнтом і переводить угоду у воронку «Продукт» (як «Аванс отримано»).
 */
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { schema, type Executor } from "../db/client";
import { normalizePhone, normalizeUsername } from "../lib/contacts";
import { AppError, notFound } from "../lib/errors";
import { audit, SYSTEM, type Actor } from "./audit";
import { addContact, createClient } from "./clients";
import { createDeal, markAdvance, moveDeal } from "./deals";
import { PIPELINES, PRODUCT_STAGE, stageId } from "./refs";

export const BOOKING_STATUSES = ["Аванс", "2 оплата", "Оплачено", "Відміна"] as const;
export const PAYMENT_TYPES = ["Аванс", "2 оплата", "Повна оплата", "Повернення"] as const;

const num = (v: string | number | null | undefined) => Number(v ?? 0) || 0;
const money = (n: number) => n.toFixed(2);

/** Сплачено і залишок по броні */
export async function bookingTotals(ex: Executor, bookingId: string) {
  const [r] = await ex.execute(sql`select
      coalesce(sum(case when type = 'Повернення' then -amount_eur else amount_eur end), 0)::numeric as paid
    from payments where booking_id = ${bookingId}`) as unknown as { paid: string }[];
  return { paid: num(r?.paid) };
}

/** Статус броні з оплат (відміну не чіпаємо) */
export async function recomputeBooking(ex: Executor, bookingId: string) {
  const b = await ex.query.bookings.findFirst({ where: eq(schema.bookings.id, bookingId) });
  if (!b || b.status === "Відміна") return b;
  const { paid } = await bookingTotals(ex, bookingId);
  const price = num(b.priceEur);
  const status = price > 0 && paid >= price - 0.005 ? "Оплачено" : paid > 0 && (await paymentsCount(ex, bookingId)) > 1 ? "2 оплата" : "Аванс";
  if (status !== b.status) await ex.update(schema.bookings).set({ status, updatedAt: new Date() }).where(eq(schema.bookings.id, bookingId));
  // Повна оплата - угода в «Продукт» переходить з «Бронь / оплата» на «Повна оплата»
  if (status === "Оплачено" && b.dealId) {
    const d = await ex.select({ id: schema.deals.id, code: schema.stages.code, pipe: schema.pipelines.code, status: schema.deals.status }).from(schema.deals)
      .innerJoin(schema.stages, eq(schema.stages.id, schema.deals.stageId)).innerJoin(schema.pipelines, eq(schema.pipelines.id, schema.deals.pipelineId))
      .where(eq(schema.deals.id, b.dealId)).limit(1);
    if (d[0] && d[0].status === "open" && d[0].pipe === PIPELINES.product && d[0].code === PRODUCT_STAGE.booking) {
      await moveDeal(ex, SYSTEM, d[0].id, await stageId(ex, PIPELINES.product, PRODUCT_STAGE.paidFull), { reason: "paid_full" });
    }
  }
  return { ...b, status };
}

async function paymentsCount(ex: Executor, bookingId: string) {
  const [r] = await ex.execute(sql`select count(*)::int as n from payments where booking_id = ${bookingId} and type <> 'Повернення'`) as unknown as { n: number }[];
  return r?.n ?? 0;
}

/** Броні клієнта з оплатами - для картки клієнта */
export async function clientBookings(ex: Executor, clientId: string) {
  const rows = await ex.select({ b: schema.bookings, dep: schema.departures }).from(schema.bookings)
    .leftJoin(schema.departures, eq(schema.departures.id, schema.bookings.departureId))
    .where(eq(schema.bookings.clientId, clientId)).orderBy(desc(schema.bookings.contractDate));
  const ids = rows.map((r) => r.b.id);
  const pays = ids.length ? await ex.select().from(schema.payments).where(inArray(schema.payments.bookingId, ids)).orderBy(asc(schema.payments.paidAt)) : [];
  return rows.map(({ b, dep }) => {
    const ps = pays.filter((p) => p.bookingId === b.id);
    const paid = ps.reduce((s, p) => s + (p.type === "Повернення" ? -1 : 1) * num(p.amountEur), 0);
    return {
      ...b, departureTitle: dep?.title ?? null, departureStart: dep?.startDate ?? null,
      paidEur: money(paid), balanceEur: b.status === "Відміна" ? "0.00" : money(Math.max(0, num(b.priceEur) - paid)), payments: ps,
    };
  });
}

/** Дедлайн повної оплати: за N днів до старту виїзду */
function dueFor(dep: typeof schema.departures.$inferSelect | undefined) {
  if (!dep?.startDate || dep.fullPaymentDaysBefore == null) return null;
  const d = new Date(`${dep.startDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - dep.fullPaymentDaysBefore);
  return d.toISOString().slice(0, 10);
}

export async function createBooking(ex: Executor, actor: Actor, input: {
  clientId: string; dealId?: string | null; departureId: string; priceEur?: string | null; contractNo?: string | null; contractDate?: string | null; comment?: string | null;
}) {
  const dep = await ex.query.departures.findFirst({ where: eq(schema.departures.id, input.departureId) });
  if (!dep) throw notFound("Виїзд");
  let contractNo = input.contractNo?.trim() || null;
  if (!contractNo) {
    const [r] = await ex.execute(sql`select coalesce(max(nullif(regexp_replace(contract_no, '\\D', '', 'g'), '')::int), 0) + 1 as n from bookings`) as unknown as { n: number }[];
    contractNo = String(r?.n ?? 1);
  }
  const [b] = await ex.insert(schema.bookings).values({
    contractNo, contractDate: input.contractDate ?? new Date().toISOString().slice(0, 10), departureId: dep.id, clientId: input.clientId,
    dealId: input.dealId ?? null, priceEur: input.priceEur ?? dep.priceEur, basePriceEur: dep.priceEur, dueDate: dueFor(dep),
    managerUserId: actor.userId, comment: input.comment ?? null, source: "crm",
  }).returning();
  if (input.dealId) await ex.update(schema.deals).set({ departureId: dep.id, directionId: sql`coalesce(${schema.deals.directionId}, ${dep.directionId})`, amountEur: sql`coalesce(${schema.deals.amountEur}, ${b!.priceEur})` }).where(eq(schema.deals.id, input.dealId));
  await audit(ex, actor, "booking.create", "booking", b!.id, { contractNo });
  return b!;
}

export async function updateBooking(ex: Executor, actor: Actor, id: string, patch: {
  status?: string; priceEur?: string | null; dueDate?: string | null; cancelReason?: string | null; retainedEur?: string | null; comment?: string | null; departureId?: string;
}) {
  const b = await ex.query.bookings.findFirst({ where: eq(schema.bookings.id, id) });
  if (!b) throw notFound("Бронь");
  if (patch.status === "Відміна" && !(patch.cancelReason ?? b.cancelReason)) throw new AppError("bad_request", "Вкажіть причину відміни");
  await ex.update(schema.bookings).set({
    ...patch, ...(patch.status === "Відміна" && b.status !== "Відміна" ? { cancelledAt: new Date().toISOString().slice(0, 10) } : {}),
    ...(patch.status && patch.status !== "Відміна" ? { cancelledAt: null } : {}), updatedAt: new Date(),
  }).where(eq(schema.bookings.id, id));
  await audit(ex, actor, "booking.update", "booking", id, patch);
  if (patch.status !== "Відміна") await recomputeBooking(ex, id);
  return ex.query.bookings.findFirst({ where: eq(schema.bookings.id, id) });
}

/** Оплата: перша оплата = аванс → людина стає клієнтом, угода йде у «Продукт» */
export async function addPayment(ex: Executor, actor: Actor, bookingId: string, p: { paidAt: string; amountEur: string; type: string; account?: string | null; comment?: string | null; externalId?: string | null }) {
  const b = await ex.query.bookings.findFirst({ where: eq(schema.bookings.id, bookingId) });
  if (!b) throw notFound("Бронь");
  const before = await paymentsCount(ex, bookingId);
  const inserted = await ex.insert(schema.payments).values({
    bookingId, paidAt: p.paidAt, amountEur: p.amountEur, type: p.type, account: p.account ?? null, comment: p.comment ?? null,
    externalId: p.externalId ?? null, createdByUserId: actor.userId,
  }).onConflictDoNothing().returning();
  if (!inserted.length) return null;
  if (before === 0 && p.type !== "Повернення") {
    await ex.update(schema.clients).set({ customerSince: sql`coalesce(${schema.clients.customerSince}, ${p.paidAt}::timestamptz)` }).where(eq(schema.clients.id, b.clientId));
    if (b.dealId) {
      const d = await ex.query.deals.findFirst({ where: eq(schema.deals.id, b.dealId) });
      if (d && !d.advancePaidAt) await markAdvance(ex, actor, b.dealId, { amountEur: p.amountEur, paidAt: new Date(`${p.paidAt}T12:00:00Z`) });
    }
  }
  await audit(ex, actor, "payment.create", "booking", bookingId, { amountEur: p.amountEur, type: p.type });
  await recomputeBooking(ex, bookingId);
  return inserted[0]!;
}

export async function deletePayment(ex: Executor, actor: Actor, paymentId: string) {
  const [p] = await ex.delete(schema.payments).where(eq(schema.payments.id, paymentId)).returning();
  if (!p) throw notFound("Оплату");
  await audit(ex, actor, "payment.delete", "booking", p.bookingId, { amountEur: p.amountEur, type: p.type });
  await recomputeBooking(ex, p.bookingId);
}

/** Зведення по виїздах: місця, сплачено, очікується (як колонки аркуша «Тури») */
export async function departureMoney(ex: Executor) {
  const rows = await ex.execute(sql`select b.departure_id as id,
      count(*) filter (where b.status <> 'Відміна')::int as booked,
      coalesce(sum(p.paid) filter (where b.status <> 'Відміна'), 0)::numeric as paid,
      coalesce(sum(greatest(coalesce(b.price_eur, 0) - coalesce(p.paid, 0), 0)) filter (where b.status <> 'Відміна'), 0)::numeric as expected
    from bookings b
    left join (select booking_id, sum(case when type = 'Повернення' then -amount_eur else amount_eur end) as paid from payments group by booking_id) p on p.booking_id = b.id
    where b.departure_id is not null group by b.departure_id`);
  return rows as unknown as { id: string; booked: number; paid: string; expected: string }[];
}

// ---------- Імпорт таблиці (Файл → Завантажити → Microsoft Excel) ----------

export type SheetRows = Record<string, Record<string, unknown>[]>;

/** «1 590,00 €» / 1590 → "1590.00" */
export function parseMoney(v: unknown): string | null {
  if (v == null || v === "") return null;
  if (typeof v === "number") return v.toFixed(2);
  const s = String(v).replace(/[^\d,.-]/g, "").replace(/\s/g, "");
  if (!s) return null;
  const n = Number(s.includes(",") ? s.replace(/\./g, "").replace(",", ".") : s);
  return Number.isFinite(n) ? n.toFixed(2) : null;
}

/** «03.03.2026» / Date / серійне число Excel → "2026-03-03" */
export function parseDay(v: unknown): string | null {
  if (v == null || v === "") return null;
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v.toISOString().slice(0, 10);
  if (typeof v === "number") return new Date(Math.round((v - 25569) * 86400_000)).toISOString().slice(0, 10);
  const m = String(v).trim().match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
  if (m) return `${m[3]}-${m[2]!.padStart(2, "0")}-${m[1]!.padStart(2, "0")}`;
  const iso = String(v).match(/^\d{4}-\d{2}-\d{2}/);
  return iso ? iso[0] : null;
}

const txt = (v: unknown) => {
  if (v == null) return null;
  if (typeof v === "object" && v && "text" in (v as object)) return String((v as { text: unknown }).text).trim() || null;
  const s = String(v).trim();
  return s && s !== "—" ? s : null;
};

/** Читає xlsx у рядки за заголовками першого рядка кожного аркуша */
export async function readWorkbook(buf: Buffer): Promise<SheetRows> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ArrayBuffer);
  const out: SheetRows = {};
  wb.eachSheet((ws) => {
    const head: string[] = [];
    ws.getRow(1).eachCell({ includeEmpty: true }, (c, i) => { head[i] = String(txt(c.value) ?? "").trim(); });
    const rows: Record<string, unknown>[] = [];
    ws.eachRow((row, n) => {
      if (n === 1) return;
      const r: Record<string, unknown> = {};
      row.eachCell({ includeEmpty: false }, (c, i) => {
        const k = head[i];
        if (!k) return;
        let v: unknown = c.value;
        if (v && typeof v === "object" && "result" in (v as object)) v = (v as { result: unknown }).result; // формула
        if (v && typeof v === "object" && "richText" in (v as object)) v = (v as { richText: { text: string }[] }).richText.map((t) => t.text).join("");
        r[k] = v;
      });
      if (Object.keys(r).length) rows.push(r);
    });
    out[ws.name.trim()] = rows;
  });
  return out;
}

async function clientByUsername(ex: Executor, platform: "telegram" | "instagram", nick: string | null) {
  const u = normalizeUsername(nick);
  if (!u) return null;
  const r = await ex.select({ clientId: schema.channelIdentities.clientId }).from(schema.channelIdentities)
    .innerJoin(schema.channelAccounts, eq(schema.channelAccounts.id, schema.channelIdentities.channelAccountId))
    .where(and(eq(schema.channelAccounts.platform, platform), sql`lower(${schema.channelIdentities.username}) = ${u}`)).limit(1);
  return r[0]?.clientId ?? null;
}

async function findOrCreateClient(ex: Executor, p: { name: string | null; phone: unknown; telegram: unknown; instagram: unknown; sheetId: string | null; firstContact?: string | null; note?: string | null }) {
  const phone = normalizePhone(txt(p.phone));
  let clientId: string | null = null;
  if (p.sheetId) {
    const r = await ex.select({ id: schema.clients.id }).from(schema.clients).where(and(sql`${schema.clients.customFields}->>'sheetClientId' = ${p.sheetId}`, isNull(schema.clients.deletedAt))).limit(1);
    clientId = r[0]?.id ?? null;
  }
  if (!clientId && phone) {
    const r = await ex.select({ clientId: schema.clientContacts.clientId }).from(schema.clientContacts)
      .innerJoin(schema.clients, eq(schema.clients.id, schema.clientContacts.clientId))
      .where(and(eq(schema.clientContacts.kind, "phone"), eq(schema.clientContacts.value, phone), isNull(schema.clients.deletedAt), isNull(schema.clients.mergedIntoId))).limit(1);
    clientId = r[0]?.clientId ?? null;
  }
  if (!clientId) clientId = await clientByUsername(ex, "telegram", txt(p.telegram));
  if (!clientId) clientId = await clientByUsername(ex, "instagram", txt(p.instagram));
  let created = false;
  if (!clientId) {
    const c = await createClient(ex, SYSTEM, { displayName: p.name ?? "Клієнт з таблиці", phone, origin: "import", firstTouchAt: p.firstContact ? new Date(`${p.firstContact}T12:00:00Z`) : undefined });
    clientId = c.id; created = true;
  } else if (phone) {
    await addContact(ex, clientId, "phone", phone, "import");
  }
  // ПІБ з договору точніший за нік із месенджера - ставимо, якщо зараз там заглушка або нік
  const cur = await ex.query.clients.findFirst({ where: eq(schema.clients.id, clientId) });
  const fio = p.name?.split(/\s+/) ?? [];
  const extra = { ...(cur?.customFields as Record<string, unknown> ?? {}), ...(p.sheetId ? { sheetClientId: p.sheetId } : {}),
    ...(txt(p.telegram) ? { telegram: txt(p.telegram) } : {}), ...(txt(p.instagram) ? { instagram: txt(p.instagram) } : {}), ...(p.note ? { sheetNote: p.note } : {}) };
  const placeholder = !cur?.displayName || cur.displayName.startsWith("@") || cur.displayName === "Новий клієнт" || /^\+?\d[\d\s]+$/.test(cur.displayName);
  await ex.update(schema.clients).set({
    customFields: extra,
    ...(p.name && (placeholder || created) ? { displayName: p.name, lastName: fio[0] ?? null, firstName: fio[1] ?? null } : {}),
  }).where(eq(schema.clients.id, clientId));
  return clientId;
}

const PRODUCT_BY_STATUS: Record<string, string> = { "Аванс": PRODUCT_STAGE.booking, "2 оплата": PRODUCT_STAGE.booking, "Оплачено": PRODUCT_STAGE.paidFull };

/**
 * Імпорт таблиці бронювань: виїзди, клієнти, броні, оплати. Повторний імпорт оновлює, а не дублює
 * (виїзд - за №, бронь - за № договору, оплата - за ID платежу).
 */
export async function importBookingSheet(ex: Executor, actor: Actor, sheets: SheetRows) {
  const stats = { departures: 0, clients: 0, bookings: 0, payments: 0, deals: 0, skipped: 0 };
  const dirs = await ex.select().from(schema.directions);
  const users = await ex.select({ id: schema.users.id, fullName: schema.users.fullName }).from(schema.users);
  const userByName = (n: string | null) => (n ? users.find((u) => u.fullName.trim().toLowerCase() === n.trim().toLowerCase())?.id ?? null : null);

  // 1. Виїзди (аркуш «Тури»)
  const depByNo = new Map<string, typeof schema.departures.$inferSelect>();
  for (const r of sheets["Тури"] ?? []) {
    const code = txt(r["№ виїзду"]);
    if (!code) continue;
    const dirName = txt(r["Напрямок"]);
    const dir = dirs.find((d) => d.name === dirName || (d.aliases ?? []).includes(dirName ?? ""));
    const closed = r["Закрито"] === true || String(r["Закрито"]).toUpperCase() === "TRUE";
    const values = {
      code, directionId: dir?.id ?? null, title: txt(r["Тур"]) ?? `${dirName ?? "Виїзд"} ${txt(r["Дата початку"]) ?? ""}`.trim(),
      startDate: parseDay(r["Дата початку"]), endDate: parseDay(r["Дата завершення"]), seatLimit: Number(r["Ліміт місць"]) || null,
      priceEur: parseMoney(r["Вартість, €"]), advanceEur: parseMoney(r["Аванс, €"]), fullPaymentDaysBefore: Number(r["Повна оплата за N днів"]) || null,
      status: closed ? "Закритий" : txt(r["Статус"]),
    };
    const [d] = await ex.insert(schema.departures).values(values).onConflictDoUpdate({ target: schema.departures.code, set: values }).returning();
    depByNo.set(code, d!);
    stats.departures++;
  }
  for (const d of await ex.select().from(schema.departures)) if (!depByNo.has(d.code)) depByNo.set(d.code, d);

  // 2. Клієнти (аркуш «Клієнти»)
  const clientBySheet = new Map<string, string>();
  for (const r of sheets["Клієнти"] ?? []) {
    const sid = txt(r["ID клієнта"]);
    const name = txt(r["П.І.Б"]);
    if (!sid || !name) continue;
    const id = await findOrCreateClient(ex, { name, phone: r["Телефон"], telegram: r["Телеграм"], instagram: r["Instagram"], sheetId: sid, firstContact: parseDay(r["Дата першого контакту"]), note: txt(r["Примітка"]) });
    clientBySheet.set(sid, id);
    stats.clients++;
  }

  // 3. Броні (аркуш «Бронювання»)
  const bookingByContract = new Map<string, string>();
  const payerLinks: { bookingId: string; payerContract: string }[] = [];
  for (const r of sheets["Бронювання"] ?? []) {
    const contractNo = txt(r["№ договору"]);
    const fio = txt(r["П.І.Б туриста"]);
    if (!contractNo || !fio) { stats.skipped++; continue; }
    const sid = txt(r["ID клієнта"]) ?? txt(r["Ключ клієнта"]);
    const clientId = (sid && clientBySheet.get(sid)) || await findOrCreateClient(ex, { name: fio, phone: r["Телефон"], telegram: r["Телеграм"], instagram: r["Instagram"], sheetId: sid });
    const dep = depByNo.get(txt(r["№ виїзду"]) ?? txt(r["Ключ виїзду"]) ?? "");
    const status = BOOKING_STATUSES.includes(txt(r["Статус"]) as never) ? txt(r["Статус"])! : "Аванс";
    const managerName = txt(r["Менеджер"]);
    const values = {
      contractNo, contractDate: parseDay(r["Дата договору"]), departureId: dep?.id ?? null, clientId, managerName, managerUserId: userByName(managerName),
      status, priceEur: parseMoney(r["Вартість, €"]), basePriceEur: parseMoney(r["Базова ціна, €"]), dueDate: parseDay(r["Дедлайн оплати"]),
      payerName: txt(r["Платник П.І.Б"]), cancelledAt: parseDay(r["Дата відміни"]), cancelReason: txt(r["Причина відміни"]),
      retainedEur: parseMoney(r["Утримано, €"]), contractUrl: txt(r["Посилання на договір"]), comment: txt(r["Коментар"]), source: "sheet" as const, updatedAt: new Date(),
    };
    const existing = await ex.query.bookings.findFirst({ where: eq(schema.bookings.contractNo, contractNo) });
    let bookingId: string;
    let dealId = existing?.dealId ?? null;
    if (existing) { await ex.update(schema.bookings).set(values).where(eq(schema.bookings.id, existing.id)); bookingId = existing.id; }
    else { const [b] = await ex.insert(schema.bookings).values(values).returning(); bookingId = b!.id; }
    bookingByContract.set(contractNo, bookingId);
    const payer = txt(r["Платник (№ дог.)"]);
    if (payer) payerLinks.push({ bookingId, payerContract: payer });

    // Угода броні: угода клієнта по цьому виїзду, або відкрита угода, або нова у «Продукт»
    if (!dealId) {
      const cand = await ex.select().from(schema.deals).where(and(eq(schema.deals.clientId, clientId), isNull(schema.deals.deletedAt),
        dep ? sql`(${schema.deals.departureId} = ${dep.id} or (${schema.deals.departureId} is null and ${schema.deals.status} = 'open'))` : eq(schema.deals.status, "open")))
        .orderBy(sql`${schema.deals.departureId} is null`, desc(schema.deals.lastActivityAt)).limit(1);
      if (cand[0]) dealId = cand[0].id;
      else if (status !== "Відміна") {
        const at = values.contractDate ? new Date(`${values.contractDate}T12:00:00Z`) : new Date();
        const { deal } = await createDeal(ex, SYSTEM, {
          clientId, pipelineCode: PIPELINES.product, stageCode: PRODUCT_BY_STATUS[status] ?? PRODUCT_STAGE.booking,
          title: dep ? dep.title : `Договір №${contractNo}`, responsibleUserId: values.managerUserId, directionId: dep?.directionId ?? null,
          departureId: dep?.id ?? null, amountEur: values.priceEur, at,
        });
        await ex.update(schema.deals).set({ advancePaidAt: at, lastActivityAt: at }).where(eq(schema.deals.id, deal.id));
        dealId = deal.id; stats.deals++;
      }
      if (dealId) {
        await ex.update(schema.bookings).set({ dealId }).where(eq(schema.bookings.id, bookingId));
        await ex.update(schema.deals).set({ departureId: sql`coalesce(${schema.deals.departureId}, ${dep?.id ?? null})`, amountEur: sql`coalesce(${schema.deals.amountEur}, ${values.priceEur})`,
          directionId: sql`coalesce(${schema.deals.directionId}, ${dep?.directionId ?? null})` }).where(eq(schema.deals.id, dealId));
      }
    }
    if (status !== "Відміна" && values.contractDate) {
      await ex.update(schema.clients).set({ customerSince: sql`coalesce(${schema.clients.customerSince}, ${values.contractDate}::timestamptz)` }).where(eq(schema.clients.id, clientId));
    }
    stats.bookings++;
  }
  for (const l of payerLinks) {
    const pid = bookingByContract.get(l.payerContract);
    if (pid) await ex.update(schema.bookings).set({ payerBookingId: pid }).where(eq(schema.bookings.id, l.bookingId));
  }

  // 4. Оплати (аркуш «Платежі»)
  const touched = new Set<string>();
  for (const r of sheets["Платежі"] ?? []) {
    const pid = txt(r["ID платежу"]);
    const contract = txt(r["№ договору"]);
    const amount = parseMoney(r["Сума, €"]);
    const paidAt = parseDay(r["Дата платежу"]);
    if (!pid || !contract || !amount || !paidAt) continue;
    const bookingId = bookingByContract.get(contract) ?? (await ex.query.bookings.findFirst({ where: eq(schema.bookings.contractNo, contract) }))?.id;
    if (!bookingId) { stats.skipped++; continue; }
    const values = { bookingId, paidAt, amountEur: amount, type: txt(r["Тип платежу"]) ?? "Аванс", account: txt(r["Рахунок"]), comment: txt(r["Коментар"]) };
    await ex.insert(schema.payments).values({ ...values, externalId: `sheet:${pid}` }).onConflictDoUpdate({ target: schema.payments.externalId, set: values });
    touched.add(bookingId);
    stats.payments++;
  }
  // Аванс у угоді - дата і сума першої оплати
  for (const bookingId of touched) {
    const b = await ex.query.bookings.findFirst({ where: eq(schema.bookings.id, bookingId) });
    if (!b?.dealId) continue;
    const first = await ex.query.payments.findFirst({ where: and(eq(schema.payments.bookingId, bookingId), sql`${schema.payments.type} <> 'Повернення'`), orderBy: asc(schema.payments.paidAt) });
    if (first) await ex.update(schema.deals).set({ advancePaidAt: new Date(`${first.paidAt}T12:00:00Z`), advanceAmountEur: first.amountEur }).where(and(eq(schema.deals.id, b.dealId), isNull(schema.deals.advancePaidAt)));
  }
  await audit(ex, actor, "import.booking_sheet", "integration", undefined, stats);
  return stats;
}
