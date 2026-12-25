/**
 * Броні й оплати (записи 43, 53, 54) - логіка таблиці «21° WAY · Бронювання та оплати» всередині CRM.
 * Бронь = місце туриста у виїзді за договором; оплати - аванс, 2 оплата, повна оплата, повернення.
 * Сплачено = сума оплат мінус повернення; залишок = вартість - сплачено; статус броні рахується сам
 * (Аванс → 2 оплата → Оплачено), «Відміна» ставиться вручну з причиною і утриманням.
 * Перша оплата робить людину клієнтом і переводить угоду у воронку «Продукт» (як «Аванс отримано»).
 */
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { schema, type Executor } from "../db/client";
import type { BookingPlan } from "../db/schema";
import { normalizePhone, normalizeUsername } from "../lib/contacts";
import { countriesIn, NAMED_TOURS, namedTour } from "../lib/countries";
import { CLOSED } from "../lib/zones";
import { CRM_ONLY } from "../seed-data/departures";
import { readXlsx } from "../lib/xlsx";
import { AppError, notFound } from "../lib/errors";
import { audit, SYSTEM, type Actor } from "./audit";
import { addContact, createClient } from "./clients";
import { createDeal, markAdvance, moveDeal } from "./deals";

/** Поля броні, які можна редагувати в CRM: повторне завантаження таблиці з порожньою клітинкою їх не стирає */
const KEEP_IF_EMPTY = ["role", "account", "paymentScheme", "plan", "visaSubmitted", "visaSubmittedAt", "visaReceivedAt", "extraDays", "accommodation", "payMethod",
  "contractChanges", "firstContactAt", "comment", "contractUrl", "payerName", "dueDate", "basePriceEur", "contractDate", "managerName", "managerUserId"] as const;
import { PIPELINES, PRODUCT_STAGE, stageId } from "./refs";

export const BOOKING_STATUSES = ["Очікує оплати", "Прострочено", "Оплачено", "Дитина", "Відміна"] as const;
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
  if (!b || b.status === "Відміна" || b.status === "Дитина") return b;
  const { paid } = await bookingTotals(ex, bookingId);
  const price = num(b.priceEur);
  const today = new Date().toISOString().slice(0, 10);
  const status = price > 0 && paid >= price - 0.005 ? "Оплачено" : b.dueDate && b.dueDate < today ? "Прострочено" : "Очікує оплати";
  if (status !== b.status) await ex.update(schema.bookings).set({ status, updatedAt: new Date() }).where(eq(schema.bookings.id, bookingId));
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
      ...b, dueDate: nextDue(b), departureTitle: dep?.title ?? null, departureStart: dep?.startDate ?? null,
      paidEur: money(paid), balanceEur: b.status === "Відміна" ? "0.00" : money(num(b.priceEur) - paid), payments: ps,
    };
  });
}

/** «Оплатити до» - лише поки є що платити: в оплаченій броні лишається термін останнього платежу */
export const nextDue = (b: { status: string; dueDate: string | null }) => (b.status === "Оплачено" ? null : b.dueDate);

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
    managerUserId: actor.userId, comment: input.comment ?? null, source: "crm", status: "Очікує оплати",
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
      coalesce(sum(b.seats) filter (where b.status <> 'Відміна'), 0)::int as booked,
      coalesce(sum(p.paid) filter (where b.status <> 'Відміна'), 0)::numeric as paid,
      coalesce(sum(coalesce(b.price_eur, 0) - coalesce(p.paid, 0)) filter (where b.status <> 'Відміна'), 0)::numeric as expected
    from bookings b
    left join (select booking_id, sum(case when type = 'Повернення' then -amount_eur else amount_eur end) as paid from payments group by booking_id) p on p.booking_id = b.id
    where b.departure_id is not null group by b.departure_id`);
  return rows as unknown as { id: string; booked: number; paid: string; expected: string }[];
}

// ---------- Імпорт таблиці «Бронювання та оплати» (Файл → Завантажити → Microsoft Excel) ----------

export type SheetRows = Record<string, Record<string, unknown>[]>;

/** «1 590,00 €» / 1590 → "1590.00" */
export function parseMoney(v: unknown): string | null {
  if (v == null || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v.toFixed(2) : null;
  const s = String(v).replace(/[^\d,.-]/g, "");
  if (!s || s === "-") return null;
  const n = Number(s.includes(",") ? s.replace(/\./g, "").replace(",", ".") : s);
  return Number.isFinite(n) ? n.toFixed(2) : null;
}

/** «03.03.2026» / Date / серійне число Excel → "2026-03-03" */
export function parseDay(v: unknown): string | null {
  if (v == null || v === "") return null;
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v.toISOString().slice(0, 10);
  if (typeof v === "number") return v > 1000 && v < 80000 ? new Date(Math.round((Math.floor(v) - 25569) * 86400_000)).toISOString().slice(0, 10) : null;
  const m = String(v).trim().match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})/);
  if (m) return `${m[3]}-${m[2]!.padStart(2, "0")}-${m[1]!.padStart(2, "0")}`;
  const iso = String(v).match(/^\d{4}-\d{2}-\d{2}/);
  return iso ? iso[0] : null;
}

/** Текст клітинки; «-», «—» і порожнє = немає */
const txt = (v: unknown): string | null => {
  if (v == null || typeof v === "boolean") return null;
  const s = (typeof v === "number" ? (Number.isInteger(v) ? String(v) : String(v)) : String(v)).trim();
  return s && s !== "-" && s !== "—" ? s : null;
};
const yes = (v: unknown) => v === true || /^(true|так|1|yes)$/i.test(String(v ?? "").trim());
/** Перше непорожнє значення з кількох можливих назв колонки (у різних версіях таблиці назви різні) */
const pick = (r: Record<string, unknown>, ...names: string[]) => {
  for (const n of names) if (r[n] != null && r[n] !== "") return r[n];
  return null;
};
/** Номер виїзду: 6, "6", 6.0 → "6" */
const codeOf = (v: unknown) => { const t = txt(v); if (!t) return null; const n = Number(t); return Number.isFinite(n) ? String(n) : t; };

/** Читає .xlsx у рядки за заголовками першого рядка кожного аркуша */
export async function readWorkbook(buf: Buffer): Promise<SheetRows> {
  return readXlsx(buf);
}

/** Нік із «@nick», «nick» або посилання instagram.com/nick?… ; телефон - не нік */
export function nickOf(v: unknown): string | null {
  const t = txt(v);
  if (!t) return null;
  const url = t.match(/(?:instagram\.com|t\.me)\/([A-Za-z0-9._]+)/i);
  if (url) return url[1]!.toLowerCase();
  if (/^\+?[\d\s()-]{9,}$/.test(t)) return null;
  if (/\s/.test(t) || t.includes("/")) return null;
  return normalizeUsername(t);
}

/** «20.03.2026 · Аванс · +600 € | 24.06.2026 · 2-й платіж · +1 000 € · -» → оплати */
export function parsePayHistory(v: unknown): { paidAt: string; type: string; amountEur: string }[] {
  const t = txt(v);
  if (!t) return [];
  const out: { paidAt: string; type: string; amountEur: string }[] = [];
  for (const part of t.split("|")) {
    const bits = part.split("·").map((x) => x.trim());
    const paidAt = parseDay(bits[0]);
    const amountBit = bits.find((b) => /[+−-]?\s*[\d\s]+(?:[.,]\d+)?\s*€/.test(b));
    if (!paidAt || !amountBit) continue;
    const negative = /^[−-]/.test(amountBit) || /поверн/i.test(part);
    const amount = parseMoney(amountBit.replace(/[+−-]/g, ""));
    if (!amount || Number(amount) === 0) continue;
    const label = (bits[1] ?? "").toLowerCase();
    const type = negative ? "Повернення" : label.includes("аванс") ? "Аванс" : label.includes("фінал") || label.includes("повн") ? "Повна оплата" : "2 оплата";
    out.push({ paidAt, type, amountEur: amount });
  }
  return out;
}

/** Оплати броні з рядка таблиці: історія оплат, якщо її сума сходиться зі «Сплачено», інакше колонки факту */
export function paymentsOfRow(r: Record<string, unknown>) {
  const paid = Number(parseMoney(pick(r, "Сплачено, €")) ?? NaN);
  const hist = parsePayHistory(pick(r, "Історія оплат"));
  const histSum = hist.reduce((a, p) => a + (p.type === "Повернення" ? -1 : 1) * Number(p.amountEur), 0);
  if (hist.length && (!Number.isFinite(paid) || Math.abs(histSum - paid) < 0.01)) return hist;
  const cols: [string, string, string][] = [["Аванс факт, €", "Аванс коли", "Аванс"], ["2-й факт, €", "2-й коли", "2 оплата"], ["Фінал факт, €", "Фінал коли", "Повна оплата"]];
  const out: { paidAt: string; type: string; amountEur: string }[] = [];
  for (const [a, d, type] of cols) {
    const amount = parseMoney(r[a]);
    if (!amount || Number(amount) === 0) continue;
    out.push({ paidAt: parseDay(r[d]) ?? parseDay(pick(r, "Дата договору")) ?? new Date().toISOString().slice(0, 10), type, amountEur: amount });
  }
  return out.length ? out : hist;
}

export async function clientByUsername(ex: Executor, platform: "telegram" | "instagram", nick: string | null) {
  if (!nick) return null;
  const r = await ex.select({ clientId: schema.channelIdentities.clientId }).from(schema.channelIdentities)
    .innerJoin(schema.channelAccounts, eq(schema.channelAccounts.id, schema.channelIdentities.channelAccountId))
    .innerJoin(schema.clients, eq(schema.clients.id, schema.channelIdentities.clientId))
    .where(and(eq(schema.channelAccounts.platform, platform), sql`lower(${schema.channelIdentities.username}) = ${nick}`, isNull(schema.clients.deletedAt))).limit(1);
  return r[0]?.clientId ?? null;
}

const words = (s: string) => s.toLowerCase().replace(/[ʼ'’`]/g, "").split(/[^\p{L}]+/u).filter(Boolean);

/**
 * Чи ставити ПІБ з договору замість імені в картці (запис 149): так, якщо там заглушка, нік, телефон, імʼя латиницею,
 * саме імʼя без прізвища або «Юлія Мадейра Новий рік». Повне імʼя іншої людини (платила зі свого телефону) не чіпаємо.
 */
export function contractNameWins(current: string | null | undefined, contract: string) {
  const cur = current?.trim();
  if (!cur || cur.startsWith("@") || cur === "Новий клієнт" || cur === "Клієнт з таблиці" || !/\p{L}/u.test(cur)) return true;
  const now = words(cur), fio = words(contract);
  if (fio.length < 2 || now.join(" ") === fio.join(" ")) return false;
  if (now.every((w) => fio.includes(w))) return now.length < fio.length;
  if (now.includes(fio[0]!)) return false;
  return now.length === 1 || !/[а-яіїєґ]/i.test(cur) || now.includes(fio[1]!);
}

/**
 * Клієнт з рядка таблиці. Шукаємо по черзі: код клієнта з таблиці (К0002), телефон, нік Telegram, нік Instagram.
 * Імена для пошуку не використовуються (однакові ПІБ у різних людей).
 */
async function findOrCreateClient(ex: Executor, p: { name: string | null; phone: unknown; telegram: unknown; instagram: unknown; sheetId: string | null; firstContact?: string | null; birthDate?: string | null; note?: string | null }) {
  const tgRaw = txt(p.telegram);
  const tgNick = nickOf(tgRaw);
  const igNick = nickOf(p.instagram);
  const phone = normalizePhone(txt(p.phone)) ?? (tgRaw && !tgNick ? normalizePhone(tgRaw) : null);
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
  if (!clientId) clientId = await clientByUsername(ex, "telegram", tgNick);
  if (!clientId) clientId = await clientByUsername(ex, "instagram", igNick);
  // Знайдений за телефоном/ніком клієнт уже має інший код у таблиці - це інша людина
  // (наприклад, бронював і платив за неї хтось інший зі свого телефону): створюємо окремого клієнта
  if (clientId && p.sheetId) {
    const found = await ex.query.clients.findFirst({ where: eq(schema.clients.id, clientId) });
    const code = (found?.customFields as Record<string, unknown> | undefined)?.sheetClientId;
    if (code && code !== p.sheetId) clientId = null;
  }
  let created = false;
  if (!clientId) {
    const c = await createClient(ex, SYSTEM, { displayName: p.name ?? "Клієнт з таблиці", phone, origin: "import", firstTouchAt: p.firstContact ? new Date(`${p.firstContact}T12:00:00Z`) : undefined });
    clientId = c.id; created = true;
  } else if (phone) {
    await addContact(ex, clientId, "phone", phone, "import");
  }
  const cur = await ex.query.clients.findFirst({ where: eq(schema.clients.id, clientId) });
  const fio = p.name?.split(/\s+/) ?? [];
  const was = Object.fromEntries(Object.entries(cur?.customFields as Record<string, unknown> ?? {}).filter(([, v]) => v !== "-"));
  const extra = { ...was, ...(p.sheetId ? { sheetClientId: p.sheetId } : {}),
    ...(tgNick ? { telegram: `@${tgNick}` } : {}), ...(igNick ? { instagram: `@${igNick}` } : {}), ...(p.note ? { sheetNote: p.note } : {}) };
  const rename = !!p.name && (created || contractNameWins(cur?.displayName, p.name));
  await ex.update(schema.clients).set({
    customFields: extra,
    ...(p.birthDate && !cur?.birthDate ? { birthDate: p.birthDate } : {}),
    ...(rename ? { displayName: p.name!, lastName: fio[0] ?? null, firstName: fio[1] ?? null } : {}),
  }).where(eq(schema.clients.id, clientId));
  if (rename && !created && cur?.displayName !== p.name) await audit(ex, SYSTEM, "client.name_from_contract", "client", clientId, { was: cur?.displayName, now: p.name });
  return clientId;
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-zа-яіїєґ0-9]+/gi, "_").replace(/^_|_$/g, "").slice(0, 40);
const norm = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/\s+/g, " ").trim();

/** Параметр з аркуша «Довідники» (колонки «Параметр» / «Значення») */
function param(sheets: SheetRows, name: string) {
  const r = (sheets["Довідники"] ?? []).find((x) => norm(txt(x["Параметр"])) === norm(name));
  return r ? r["Значення"] : null;
}

/**
 * Усі виїзди таблиці. Аркуш «Тури» - це фільтр: щойно виїзду ставлять «Закрити набір», він звідти зникає,
 * а броні на нього лишаються. Повний список - у «Довідниках», тому беремо і звідти (запис 149).
 */
function tourRows(sheets: SheetRows) {
  const shown = sheets["Тури"] ?? [];
  const codes = new Set(shown.map((r) => codeOf(pick(r, "№", "№ виїзду"))));
  return [...shown, ...(sheets["Довідники"] ?? []).filter((r) => { const c = codeOf(r["№ виїзду"]); return !!c && !codes.has(c) && !!parseDay(r["Дата початку"]); })];
}

/** Виїзди з аркушів «Тури» і «Довідники». Існуючий виїзд шукаємо за датою старту і напрямком, потім за назвою - не за номером:
 *  номери в старому довіднику й у таблиці різні (помилка першого імпорту 11.12). */
async function importTours(ex: Executor, sheets: SheetRows) {
  const advanceDefault = parseMoney(param(sheets, "Аванс за 1 місце, €"));
  const fullDaysDefault = Number(txt(param(sheets, "Фінальна оплата за N днів до старту"))) || null;
  const dirs = await ex.select().from(schema.directions);
  const dirFor = async (name: string | null) => {
    if (!name) return null;
    const n = norm(name), tour = namedTour(name);
    let d = dirs.find((x) => x.code === tour?.direction) ?? dirs.find((x) => norm(x.name) === n || (x.aliases ?? []).some((a) => norm(a) === n));
    if (!d) {
      const [nd] = await ex.insert(schema.directions).values({ code: `t_${slug(name) || Date.now()}`, name, aliases: [n] }).onConflictDoNothing().returning();
      d = nd ?? (await ex.query.directions.findFirst({ where: eq(schema.directions.code, `t_${slug(name)}`) }));
      if (d) dirs.push(d);
    }
    return d?.id ?? null;
  };

  const rows: { code: string; values: Omit<typeof schema.departures.$inferInsert, "code"> }[] = [];
  for (const r of tourRows(sheets)) {
    const code = codeOf(pick(r, "№", "№ виїзду"));
    if (!code) continue;
    const dirName = txt(pick(r, "Напрямок"));
    const start = parseDay(pick(r, "Початок", "Дата початку"));
    const closed = yes(pick(r, "Закрито", "Закрити набір"));
    rows.push({ code, values: {
      directionId: await dirFor(dirName),
      title: txt(pick(r, "А", "Для вибору", "Тур")) ?? `${dirName ?? "Виїзд"} ${start ?? ""}`.trim(),
      startDate: start, endDate: parseDay(pick(r, "Завершення", "Дата завершення")),
      seatLimit: Number(txt(pick(r, "Ліміт", "Ліміт місць"))) || null,
      priceEur: parseMoney(pick(r, "Вартість, €")), advanceEur: parseMoney(pick(r, "Аванс, €")) ?? advanceDefault,
      fullPaymentDaysBefore: Number(txt(pick(r, "Повна оплата за N днів"))) || fullDaysDefault,
      status: closed ? CLOSED : txt(pick(r, "Статус")),
    } });
  }
  const existing = await ex.select().from(schema.departures);
  const isCrmOnly = (e: { code: string }) => e.code.startsWith(CRM_ONLY);
  const inTourCountry = (rowDir: string | null, tourDir: string | null) => {
    const tour = NAMED_TOURS.find((t) => t.direction === dirs.find((x) => x.id === tourDir)?.code);
    return !!tour && countriesIn(dirs.find((x) => x.id === rowDir)?.name).includes(tour.country);
  };
  const used = new Set<string>();
  const match = new Map<string, typeof existing[number]>();
  for (const row of rows) {
    const v = row.values;
    const m = existing.find((e) => !used.has(e.id) && e.code === row.code && e.startDate === v.startDate)
      ?? existing.find((e) => !used.has(e.id) && v.startDate && e.startDate === v.startDate && e.directionId === v.directionId)
      ?? existing.find((e) => !used.has(e.id) && norm(e.title) === norm(v.title))
      ?? existing.find((e) => !used.has(e.id) && isCrmOnly(e) && e.startDate === v.startDate && inTourCountry(v.directionId ?? null, e.directionId));
    if (m) { used.add(m.id); match.set(row.code, m); }
  }
  // Звільняємо номери, які в таблиці означають інший виїзд
  const fileCodes = new Set(rows.map((r) => r.code));
  for (const e of existing) {
    if (fileCodes.has(e.code) && match.get(e.code)?.id !== e.id) {
      await ex.update(schema.departures).set({ code: `old-${e.code}-${e.id.slice(0, 6)}` }).where(eq(schema.departures.id, e.id));
    }
  }
  const byCode = new Map<string, typeof schema.departures.$inferSelect>();
  for (const row of rows) {
    const m = match.get(row.code);
    // Тур з власною назвою в таблиці записали просто країною - лишаємо його напрямок і назву
    const own = m && inTourCountry(row.values.directionId ?? null, m.directionId) ? { directionId: m.directionId, title: m.title } : {};
    const [d] = m
      ? await ex.update(schema.departures).set({ ...row.values, ...own, code: row.code }).where(eq(schema.departures.id, m.id)).returning()
      : await ex.insert(schema.departures).values({ ...row.values, code: row.code }).returning();
    byCode.set(row.code, d!);
  }
  // Виїзди, яких у таблиці немає: без угод і броней - видаляємо, інакше залишаємо з позначкою
  let removed = 0;
  if (rows.length) {
    for (const e of existing.filter((x) => !used.has(x.id) && !isCrmOnly(x))) {
      const refs = await ex.execute(sql`select (select count(*) from deals where departure_id = ${e.id})::int + (select count(*) from bookings where departure_id = ${e.id})::int as n`) as unknown as { n: number }[];
      if (!refs[0]?.n) { await ex.delete(schema.departures).where(eq(schema.departures.id, e.id)); removed++; }
      else await ex.update(schema.departures).set({ status: "Немає в таблиці" }).where(eq(schema.departures.id, e.id));
    }
  }
  return { byCode, count: rows.length, removed };
}

/** Коли таблицю завантажували востаннє і що з неї взято (з журналу дій) */
export async function lastSheetImport(ex: Executor) {
  const [r] = await ex.select({ at: schema.auditLog.at, details: schema.auditLog.details }).from(schema.auditLog)
    .where(and(eq(schema.auditLog.entity, "integration"), eq(schema.auditLog.action, "import.booking_sheet"))).orderBy(desc(schema.auditLog.at)).limit(1);
  return r ? { at: r.at, ...(r.details as Record<string, number>) } : null;
}

const STATUS_OF: Record<string, string> = { "аванс": "Очікує оплати", "2 оплата": "Очікує оплати" };

/**
 * Імпорт таблиці бронювань: виїзди, клієнти, броні, оплати. Повторний імпорт оновлює, а не дублює:
 * виїзд - за датою і напрямком, бронь - за «Код запису» (або № договору), оплати броні з таблиці замінюються.
 */
/** План оплат з колонок таблиці (Аванс план / 2-й план, строк / Фінал план, строк) */
export function planOfRow(r: Record<string, unknown>): BookingPlan | null {
  const part = (amount: unknown, due: unknown) => {
    const a = parseMoney(amount); const d = parseDay(due);
    return a || d ? { amount: a ? Number(a) : null, due: d } : undefined;
  };
  const plan: BookingPlan = {
    advance: part(pick(r, "Аванс план, €", "Аванс план"), pick(r, "Аванс строк")),
    second: part(pick(r, "2-й план, €", "2-й план"), pick(r, "2-й строк")),
    final: part(pick(r, "Фінал план, €", "Фінал план"), pick(r, "Фінал строк")),
  };
  return plan.advance || plan.second || plan.final ? plan : null;
}

export async function importBookingSheet(ex: Executor, actor: Actor, sheets: SheetRows) {
  const stats = { departures: 0, departuresRemoved: 0, clients: 0, bookings: 0, cancelled: 0, payments: 0, deals: 0, skipped: 0, mismatches: 0, matchedFromCrm: 0 };
  const users = await ex.select({ id: schema.users.id, fullName: schema.users.fullName }).from(schema.users);
  const userByName = (n: string | null) => (n ? users.find((u) => norm(u.fullName) === norm(n))?.id ?? null : null);
  const today = new Date().toISOString().slice(0, 10);

  // 1. Виїзди
  const tours = await importTours(ex, sheets);
  stats.departures = tours.count; stats.departuresRemoved = tours.removed;
  const depByNo = tours.byCode;
  if (!tours.count) for (const d of await ex.select().from(schema.departures)) depByNo.set(d.code, d);

  // 2. Клієнти
  const clientBySheet = new Map<string, string>();
  for (const r of sheets["Клієнти"] ?? []) {
    const sid = txt(pick(r, "Код клієнта", "ID клієнта"));
    const name = txt(pick(r, "П.І.Б"));
    if (!sid || !name) continue;
    clientBySheet.set(sid, await findOrCreateClient(ex, { name, phone: r["Телефон"], telegram: r["Телеграм"], instagram: r["Instagram"], sheetId: sid,
      firstContact: parseDay(pick(r, "Перший контакт", "Дата першого контакту")), birthDate: parseDay(r["Дата народження"]), note: txt(r["Примітка"]) }));
    stats.clients++;
  }

  // 3. Броні з оплатами
  const bookingByKey = new Map<string, string>();
  const bookingByContract = new Map<string, string>();
  const parentLinks: { bookingId: string; parentKey: string }[] = [];
  const touched = new Set<string>();
  const order: { bookingId: string; groupKey: string; parentKey: string | null; child: boolean }[] = [];
  const dealOfBooking = new Map<string, string>();
  const groupDeals = new Map<string, string>();
  for (const r of sheets["Бронювання"] ?? []) {
    const contractNo = txt(pick(r, "№ договору"));
    const fio = txt(pick(r, "П.І.Б туриста"));
    if (!contractNo || !fio) { if (contractNo || fio) stats.skipped++; continue; }
    const key = txt(pick(r, "Код запису")) ?? `contract:${contractNo}:${norm(fio)}`;
    const sid = txt(pick(r, "Код клієнта", "ID клієнта", "Ключ клієнта"));
    const clientId = (sid && clientBySheet.get(sid)) || await findOrCreateClient(ex, { name: fio, phone: r["Телефон"], telegram: r["Телеграм"], instagram: r["Instagram"], sheetId: sid,
      firstContact: parseDay(pick(r, "Дата першого контакту")), birthDate: parseDay(r["Дата народження"]) });
    if (sid) clientBySheet.set(sid, clientId);
    const tourNo = codeOf(pick(r, "№ виїзду", "Ключ виїзду"));
    const dep = depByNo.get(tourNo ?? "");
    const cancelled = yes(r["Відміна"]) || txt(r["Статус"]) === "Відміна";
    const rawStatus = txt(r["Статус"]);
    const status = cancelled ? "Відміна" : STATUS_OF[norm(rawStatus)] ?? rawStatus ?? "Очікує оплати";
    const managerName = txt(r["Менеджер"]);
    const parentKey = txt(r["Код дорослого"]);
    const values = {
      contractNo, externalKey: key, contractDate: parseDay(r["Дата договору"]), departureId: dep?.id ?? null as string | null, clientId, managerName, managerUserId: userByName(managerName),
      status, seats: Math.max(1, Math.round(Number(txt(r["Місць"])) || 1)), priceEur: parseMoney(r["Вартість, €"]), basePriceEur: parseMoney(r["Базова ціна, €"]),
      dueDate: parseDay(pick(r, "Дата наступного", "Дедлайн оплати")),
      payerName: txt(pick(r, "Батько / мати (для дитини)", "Платник П.І.Б")),
      cancelledAt: cancelled ? parseDay(r["Дата відміни"]) ?? today : null, cancelReason: cancelled ? txt(r["Причина відміни"]) ?? "Відміна в таблиці" : null,
      retainedEur: parseMoney(r["Утримано, €"]), contractUrl: txt(r["Посилання на договір"]),
      comment: txt(r["Коментар"]),
      role: txt(pick(r, "Роль", "Роль у поїздці")) ?? (status === "Дитина" ? "Дитина" : null),
      account: txt(r["Рахунок"]), paymentScheme: txt(r["Схема оплати"]),
      plan: planOfRow(r),
      visaSubmitted: txt(r["Подали на візу"]), visaSubmittedAt: parseDay(r["Дата подачі на візу"]),
      visaReceived: yes(r["Візу отримано"]), visaReceivedAt: parseDay(r["Дата отримання візи"]),
      extraDays: txt(r["Додаткові дні"]), accommodation: txt(r["Проживання (з ким)"]), payMethod: txt(r["Як планує оплатити"]),
      contractChanges: txt(r["Зміни по договору"]), firstContactAt: parseDay(r["Дата першого контакту"]),
      source: "sheet" as const, updatedAt: new Date(),
    };
    let existing = await ex.query.bookings.findFirst({ where: eq(schema.bookings.externalKey, key) });
    // Запис 110: бронь, заведена менеджером у CRM, і та сама бронь у таблиці - одна бронь (людина + виїзд), без задвоєння
    if (!existing && dep && !cancelled) {
      const [crm] = await ex.select().from(schema.bookings).where(and(isNull(schema.bookings.externalKey), eq(schema.bookings.clientId, clientId),
        eq(schema.bookings.departureId, dep.id), sql`${schema.bookings.status} <> 'Відміна'`)).orderBy(asc(schema.bookings.createdAt)).limit(1);
      if (crm) { existing = crm; stats.matchedFromCrm++; }
    }
    // Розбіжності CRM і таблиці: таблиця головніша, тому її значення перезаписують CRM, а різницю підсвічуємо
    const notes: string[] = [];
    // Виїзду з таким номером у файлі немає - бронь лишається на своєму виїзді, а не випадає з нього
    if (!dep) {
      values.departureId = existing?.departureId ?? null;
      notes.push(`Виїзду №${tourNo ?? "?"} немає в таблиці`);
    }
    if (existing) {
      const money = (v: string | null) => (v == null ? null : Number(v));
      if (values.priceEur != null && existing.priceEur != null && Math.abs(money(existing.priceEur)! - money(values.priceEur)!) >= 0.5) {
        notes.push(`Вартість у CRM була ${money(existing.priceEur)} €, у таблиці ${money(values.priceEur)} €`);
      }
      if (existing.seats !== values.seats) notes.push(`Місць у CRM було ${existing.seats}, у таблиці ${values.seats}`);
      if (existing.departureId && values.departureId && existing.departureId !== values.departureId) notes.push("У CRM був інший виїзд");
    }
    let bookingId: string;
    let dealId = existing?.dealId ?? null;
    if (existing) {
      // Порожня клітинка в таблиці не стирає те, що менеджер заповнив у CRM (роль, візи, проживання, коментар...)
      const keep = values as Record<string, unknown>;
      const old = existing as unknown as Record<string, unknown>;
      for (const k of KEEP_IF_EMPTY) if ((keep[k] == null || keep[k] === "") && old[k] != null && old[k] !== "") keep[k] = old[k];
      if (!txt(r["Візу отримано"]) && existing.visaReceived) keep.visaReceived = true;
      await ex.update(schema.bookings).set(values).where(eq(schema.bookings.id, existing.id)); bookingId = existing.id;
    }
    else { const [b] = await ex.insert(schema.bookings).values(values).returning(); bookingId = b!.id; }
    bookingByKey.set(key, bookingId);
    bookingByContract.set(contractNo, bookingByContract.get(contractNo) ?? bookingId);
    if (parentKey) parentLinks.push({ bookingId, parentKey });
    if (cancelled) stats.cancelled++;

    // Оплати броні: з таблиці замінюємо повністю. Внесена в CRM оплата з тією ж сумою (дата ±7 днів) стає оплатою з таблиці,
    // а та, якої в таблиці немає, лишається і підсвічується (запис 110)
    const pays = paymentsOfRow(r);
    const ids: string[] = [];
    const crmPays = await ex.select().from(schema.payments).where(and(eq(schema.payments.bookingId, bookingId), isNull(schema.payments.externalId)));
    for (const [i, p] of pays.entries()) {
      const externalId = `sheet:${key}:${i + 1}`;
      ids.push(externalId);
      const already = await ex.query.payments.findFirst({ where: eq(schema.payments.externalId, externalId) });
      if (!already) {
        const days = (a: string, b: string) => Math.abs(new Date(a).getTime() - new Date(b).getTime()) / 86400_000;
        const twin = crmPays.find((c) => Math.abs(Number(c.amountEur) - Number(p.amountEur)) < 0.5 && days(c.paidAt, p.paidAt) <= 7 && (c.type === "Повернення") === (p.type === "Повернення"));
        if (twin) {
          await ex.update(schema.payments).set({ externalId, mismatch: null }).where(eq(schema.payments.id, twin.id));
          crmPays.splice(crmPays.indexOf(twin), 1);
        }
      }
      const pv = { bookingId, paidAt: p.paidAt, amountEur: p.amountEur, type: p.type, account: txt(r["Рахунок"]), comment: null };
      await ex.insert(schema.payments).values({ ...pv, externalId }).onConflictDoUpdate({ target: schema.payments.externalId, set: pv });
      stats.payments++;
    }
    await ex.delete(schema.payments).where(and(eq(schema.payments.bookingId, bookingId), sql`${schema.payments.externalId} like 'sheet:%'`,
      ids.length ? sql`${schema.payments.externalId} not in (${sql.join(ids.map((x) => sql`${x}`), sql`, `)})` : sql`true`));
    for (const c of crmPays) {
      await ex.update(schema.payments).set({ mismatch: "Немає в таблиці" }).where(eq(schema.payments.id, c.id));
      notes.push(`Оплати ${Number(c.amountEur)} € від ${c.paidAt.split("-").reverse().join(".")} немає в таблиці`);
    }
    await ex.update(schema.bookings).set({ mismatch: notes.length ? notes.join("; ") : null }).where(eq(schema.bookings.id, bookingId));
    if (notes.length) stats.mismatches++;
    if (pays.length) touched.add(bookingId);

    const groupKey = `c:${contractNo}:${dep?.id ?? "-"}`;
    order.push({ bookingId, groupKey, parentKey, child: status === "Дитина" || !!parentKey });
    // Дитина - в угоду батьків, люди з одним договором на один виїзд - в одну угоду
    if (!dealId && !cancelled) {
      const parentId = parentKey ? bookingByKey.get(parentKey) : undefined;
      const groupDeal = parentId ? dealOfBooking.get(parentId) : groupDeals.get(groupKey);
      if (groupDeal) {
        dealId = groupDeal;
        await ex.update(schema.bookings).set({ dealId }).where(eq(schema.bookings.id, bookingId));
      }
    }
    // Угода броні: угода клієнта по цьому виїзду; для майбутнього виїзду - його відкрита угода; інакше нова у «Продукт»
    if (!dealId && !cancelled) {
      const tourOver = !!dep?.endDate && dep.endDate < today;
      const same = dep ? await ex.select().from(schema.deals).where(and(eq(schema.deals.clientId, clientId), isNull(schema.deals.deletedAt), eq(schema.deals.departureId, dep.id))).limit(1) : [];
      const open = !same[0] && !tourOver ? await ex.select().from(schema.deals).where(and(eq(schema.deals.clientId, clientId), isNull(schema.deals.deletedAt), eq(schema.deals.status, "open"), isNull(schema.deals.departureId)))
        .orderBy(desc(schema.deals.lastActivityAt)).limit(1) : [];
      const cand = same[0] ?? open[0];
      const at = values.contractDate ? new Date(`${values.contractDate}T12:00:00Z`) : new Date();
      if (cand) dealId = cand.id;
      else {
        const stageCode = tourOver ? PRODUCT_STAGE.won : PRODUCT_STAGE.booking;
        // Одна відкрита угода на клієнта у воронці: друга бронь того ж клієнта на майбутній виїзд стає до неї
        const { deal, created } = await createDeal(ex, SYSTEM, {
          clientId, pipelineCode: PIPELINES.product, stageCode, title: dep ? dep.title : `Договір №${contractNo}`,
          responsibleUserId: values.managerUserId, directionId: dep?.directionId ?? null, departureId: dep?.id ?? null, amountEur: values.priceEur, at,
        });
        if (created) {
          await ex.update(schema.deals).set({
            advancePaidAt: at, lastActivityAt: at, customFields: { fromSheet: true },
            ...(tourOver ? { status: "won" as const, closedAt: dep?.endDate ? new Date(`${dep.endDate}T12:00:00Z`) : at } : {}),
          }).where(eq(schema.deals.id, deal.id));
          stats.deals++;
        }
        dealId = deal.id;
      }
      await ex.update(schema.bookings).set({ dealId }).where(eq(schema.bookings.id, bookingId));
      await ex.update(schema.deals).set({ departureId: sql`coalesce(${schema.deals.departureId}, ${dep?.id ?? null})`, amountEur: sql`coalesce(${schema.deals.amountEur}, ${values.priceEur})`,
        directionId: sql`coalesce(${schema.deals.directionId}, ${dep?.directionId ?? null})` }).where(eq(schema.deals.id, dealId));
      // Відкрита угода з продажів, а людина вже має бронь на майбутній виїзд - переводимо у «Продукт»
      if (!same[0] && open[0] && pays.length) {
        const first = pays.find((p) => p.type !== "Повернення");
        await markAdvance(ex, SYSTEM, dealId, { amountEur: first?.amountEur ?? null, paidAt: first ? new Date(`${first.paidAt}T12:00:00Z`) : at }).catch(() => undefined);
      }
    }
    if (dealId) { dealOfBooking.set(bookingId, dealId); if (!parentKey && !groupDeals.has(groupKey)) groupDeals.set(groupKey, dealId); }
    if (!cancelled && values.contractDate) {
      await ex.update(schema.clients).set({ customerSince: sql`coalesce(${schema.clients.customerSince}, ${values.contractDate}::timestamptz)` }).where(eq(schema.clients.id, clientId));
    }
    stats.bookings++;
  }
  for (const l of parentLinks) {
    const pid = bookingByKey.get(l.parentKey);
    if (pid && pid !== l.bookingId) await ex.update(schema.bookings).set({ payerBookingId: pid }).where(eq(schema.bookings.id, l.bookingId));
  }
  // Учасники однієї поїздки в одній угоді: дитина - до батьків, один договір - одна угода.
  // Порожні угоди, створені імпортом під окрему людину, прибираємо (м'яко, з можливістю відновити)
  for (const o of order) {
    const cur = dealOfBooking.get(o.bookingId);
    if (!cur) continue;
    const parentId = o.parentKey ? bookingByKey.get(o.parentKey) : undefined;
    const target = parentId ? dealOfBooking.get(parentId) : groupDeals.get(o.groupKey);
    if (!target || target === cur) continue;
    await ex.update(schema.bookings).set({ dealId: target }).where(eq(schema.bookings.id, o.bookingId));
    dealOfBooking.set(o.bookingId, target);
    const left = await ex.select({ n: sql<number>`count(*)::int` }).from(schema.bookings).where(eq(schema.bookings.dealId, cur));
    const old = await ex.query.deals.findFirst({ where: eq(schema.deals.id, cur) });
    if (!left[0]?.n && (old?.customFields as { fromSheet?: boolean } | null)?.fromSheet) {
      await ex.update(schema.deals).set({ deletedAt: new Date() }).where(eq(schema.deals.id, cur));
      stats.deals = Math.max(0, stats.deals - 1);
    }
  }

  // 4. Окремий аркуш «Платежі» (стара версія таблиці)
  for (const r of sheets["Платежі"] ?? []) {
    const pid = txt(r["ID платежу"]);
    const contract = txt(r["№ договору"]);
    const amount = parseMoney(r["Сума, €"]);
    const paidAt = parseDay(r["Дата платежу"]);
    if (!pid || !contract || !amount || !paidAt) continue;
    const bookingId = bookingByContract.get(contract);
    if (!bookingId) { stats.skipped++; continue; }
    const values = { bookingId, paidAt, amountEur: amount, type: txt(r["Тип платежу"]) ?? "Аванс", account: txt(r["Рахунок"]), comment: txt(r["Коментар"]) };
    await ex.insert(schema.payments).values({ ...values, externalId: `sheet:pay:${pid}` }).onConflictDoUpdate({ target: schema.payments.externalId, set: values });
    touched.add(bookingId);
    stats.payments++;
  }
  // Аванс у угоді - дата і сума першої оплати
  for (const bookingId of touched) {
    const b = await ex.query.bookings.findFirst({ where: eq(schema.bookings.id, bookingId) });
    if (!b?.dealId) continue;
    const first = await ex.query.payments.findFirst({ where: and(eq(schema.payments.bookingId, bookingId), sql`${schema.payments.type} <> 'Повернення'`), orderBy: asc(schema.payments.paidAt) });
    if (first) await ex.update(schema.deals).set({ advancePaidAt: new Date(`${first.paidAt}T12:00:00Z`), advanceAmountEur: first.amountEur })
      .where(and(eq(schema.deals.id, b.dealId), sql`(${schema.deals.advancePaidAt} is null or (${schema.deals.customFields}->>'fromSheet') = 'true')`));
  }
  // Броні, які є лише в CRM (менеджер вніс, а в таблицю ще ні) - підсвічуємо
  if ((sheets["Бронювання"] ?? []).length) {
    const only = await ex.update(schema.bookings).set({ mismatch: "Броні немає в таблиці" })
      .where(and(isNull(schema.bookings.externalKey), sql`${schema.bookings.status} <> 'Відміна'`)).returning({ id: schema.bookings.id });
    stats.mismatches += only.length;
  }
  await audit(ex, actor, "import.booking_sheet", "integration", undefined, stats);
  return stats;
}
