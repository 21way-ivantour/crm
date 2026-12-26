/**
 * Учасники поїздки (записи 72-76): кожна людина у виїзді - окрема бронь з роллю.
 * Угода = поїздка родини/компанії; дорослі мають свій договір і платять самі, за дитину платить один з батьків.
 * Дані туриста (ПІБ, телефон, дата народження, паспорт, віза, план оплат) вносяться в угоді і видно в картці виїзду.
 */
import { and, asc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { schema, type Executor } from "../db/client";
import type { BookingPlan } from "../db/schema";
import { normalizePhone } from "../lib/contacts";
import { AppError, notFound } from "../lib/errors";
import { gapsOf } from "../lib/missing";
import { audit, type Actor } from "./audit";
import { addContact, createClient } from "./clients";
import { createBooking, nextDue, recomputeBooking } from "./bookings";
import { readPassport, savePassport, type Passport } from "./workspace";

export const ROLES = ["Сам", "Дружина", "Чоловік", "Син", "Донька", "Мама", "Тато", "Друг", "Подруга", "Інше", "Дитина"] as const;
export const CHILD_ROLES = new Set(["Син", "Донька", "Дитина"]);
const num = (v: string | number | null | undefined) => Number(v ?? 0) || 0;

export type Member = Awaited<ReturnType<typeof bookingRows>>[number];

/** Повні рядки броней з даними людини - для угоди і для картки виїзду */
async function bookingRows(ex: Executor, where: SQL, opts: { passport: boolean; contacts: boolean }) {
  const rows = await ex.select({ b: schema.bookings, c: schema.clients, dep: schema.departures, dealTitle: schema.deals.title, dealClientId: schema.deals.clientId })
    .from(schema.bookings)
    .innerJoin(schema.clients, eq(schema.clients.id, schema.bookings.clientId))
    .leftJoin(schema.departures, eq(schema.departures.id, schema.bookings.departureId))
    .leftJoin(schema.deals, eq(schema.deals.id, schema.bookings.dealId))
    .where(where).orderBy(asc(schema.bookings.contractNo), asc(schema.bookings.createdAt));
  const ids = rows.map((r) => r.b.id);
  const pays = ids.length ? await ex.select().from(schema.payments).where(inArray(schema.payments.bookingId, ids)).orderBy(asc(schema.payments.paidAt)) : [];
  const people = [...new Set(rows.map((r) => r.c.id))];
  const D = schema.clientDocuments;
  const files = people.length ? await ex.select({ id: D.id, clientId: D.clientId, dealId: D.dealId, category: D.category, fileName: D.fileName, mime: D.mime }).from(D)
    .where(and(inArray(D.clientId, people), isNull(D.deletedAt))).orderBy(asc(D.createdAt)) : [];
  const tickets = files.filter((f) => f.category === "Квитки");
  const nameOf = new Map(rows.map((r) => [r.b.id, r.c.displayName]));
  const ownerIds = [...new Set(rows.map((r) => r.dealClientId).filter((x): x is string => !!x))];
  const owners = ownerIds.length ? await ex.select({ id: schema.clients.id, name: schema.clients.displayName }).from(schema.clients).where(inArray(schema.clients.id, ownerIds)) : [];
  const nameOfClient = new Map(owners.map((o) => [o.id, o.name]));
  return rows.map(({ b, c, dep, dealTitle, dealClientId }) => {
    const ps = pays.filter((p) => p.bookingId === b.id);
    const paid = ps.reduce((s, p) => s + (p.type === "Повернення" ? -1 : 1) * num(p.amountEur), 0);
    const cf = (c.customFields ?? {}) as Record<string, unknown>;
    const passport: Passport | null = opts.passport ? readPassport(c.customFields) : null;
    // Паспорт - раз і назавжди, решта документів - лише цієї поїздки (або без угоди)
    const docs = [...new Set(files.filter((f) => f.clientId === c.id && (f.category === "Паспорт" || !f.dealId || f.dealId === b.dealId)).map((f) => f.category))];
    return {
      id: b.id, clientId: c.id, dealId: b.dealId, dealTitle, dealClientId, dealClientName: dealClientId ? nameOfClient.get(dealClientId) ?? null : null, departureId: b.departureId, departureTitle: dep?.title ?? null,
      name: c.displayName, birthDate: c.birthDate,
      phone: opts.contacts ? c.primaryPhone : null,
      telegram: opts.contacts ? (cf.telegram as string | undefined) ?? null : null,
      instagram: opts.contacts ? (cf.instagram as string | undefined) ?? null : null,
      docs, hasPassport: typeof cf.passportEnc === "string",
      passport, passportValidUntil: opts.passport ? c.passportValidUntil : null,
      contractNo: b.contractNo, contractDate: b.contractDate, contractUrl: b.contractUrl, role: b.role, status: b.status, seats: b.seats,
      managerName: b.managerName, account: b.account, paymentScheme: b.paymentScheme, plan: b.plan,
      priceEur: b.priceEur, paidEur: paid.toFixed(2), balanceEur: b.status === "Відміна" ? "0.00" : (num(b.priceEur) - paid).toFixed(2), dueDate: nextDue(b),
      payerBookingId: b.payerBookingId, payerName: (b.payerBookingId && nameOf.get(b.payerBookingId)) || b.payerName,
      visaSubmitted: b.visaSubmitted, visaSubmittedAt: b.visaSubmittedAt, visaReceived: b.visaReceived, visaReceivedAt: b.visaReceivedAt,
      extraDays: b.extraDays, accommodation: b.accommodation, flyFrom: b.flyFrom, route: b.route, payMethod: b.payMethod, comment: b.comment, contractChanges: b.contractChanges,
      cancelledAt: b.cancelledAt, cancelReason: b.cancelReason, payments: ps, mismatch: b.mismatch,
      tickets: tickets.filter((t) => t.clientId === c.id && (!t.dealId || t.dealId === b.dealId)).map(({ id, fileName, mime }) => ({ id, fileName, mime })),
    };
  });
}

export function dealMembers(ex: Executor, dealId: string, opts: { passport: boolean; contacts: boolean }) {
  return bookingRows(ex, eq(schema.bookings.dealId, dealId), opts);
}

/** Скільки людей майбутніх виїздів ще не готові: виїзд → { не готові, усього } (запис 151) */
export async function departureGaps(ex: Executor, today: string) {
  const deps = await ex.select({ id: schema.departures.id, end: schema.departures.endDate }).from(schema.departures).where(sql`coalesce(${schema.departures.endDate}, ${schema.departures.startDate}) >= ${today}::date`);
  const out = new Map<string, { notReady: number; people: number }>();
  if (!deps.length) return out;
  const end = new Map(deps.map((d) => [d.id, d.end]));
  for (const m of await bookingRows(ex, inArray(schema.bookings.departureId, deps.map((d) => d.id)), { passport: true, contacts: false })) {
    if (m.status === "Відміна") continue;
    const s = out.get(m.departureId!) ?? { notReady: 0, people: 0 };
    s.people++;
    if (Object.keys(gapsOf(m, end.get(m.departureId!) ?? null)).length) s.notReady++;
    out.set(m.departureId!, s);
  }
  return out;
}

export function departureTravellers(ex: Executor, departureId: string, opts: { passport: boolean; contacts: boolean }) {
  return bookingRows(ex, eq(schema.bookings.departureId, departureId), opts);
}

export type MemberInput = {
  clientId?: string | null; name?: string | null; phone?: string | null; birthDate?: string | null;
  role?: string | null; payerBookingId?: string | null; priceEur?: string | null; contractNo?: string | null; account?: string | null;
};

/** Новий учасник поїздки в угоді: людина (існуюча або нова картка) + бронь на виїзд угоди */
export async function addMember(ex: Executor, actor: Actor, dealId: string, input: MemberInput) {
  const deal = await ex.query.deals.findFirst({ where: and(eq(schema.deals.id, dealId), isNull(schema.deals.deletedAt)) });
  if (!deal) throw notFound("Угоду");
  if (!deal.departureId) throw new AppError("bad_request", "Спершу оберіть виїзд в угоді - учасник додається на конкретний виїзд");
  const existing = await ex.select({ n: schema.bookings.id }).from(schema.bookings).where(eq(schema.bookings.dealId, dealId));
  let clientId = input.clientId ?? null;
  const child = !!input.role && CHILD_ROLES.has(input.role);
  if (!clientId) {
    // Перший учасник угоди - зазвичай сам клієнт угоди
    if (!input.name?.trim() && !existing.length) clientId = deal.clientId;
    else {
      if (!input.name?.trim()) throw new AppError("bad_request", "Вкажіть ПІБ учасника");
      // Дитина з телефоном батьків - окрема людина, телефон батьків лише як контакт
      const c = await createClient(ex, actor, { displayName: input.name.trim(), phone: child ? null : input.phone, origin: "manual" });
      clientId = c.id;
      const phone = normalizePhone(input.phone);
      if (child && phone) await addContact(ex, clientId, "phone", phone, "manual");
    }
  }
  if (input.birthDate) await ex.update(schema.clients).set({ birthDate: input.birthDate }).where(eq(schema.clients.id, clientId));
  const b = await createBooking(ex, actor, { clientId, dealId, departureId: deal.departureId, priceEur: input.priceEur ?? null, contractNo: input.contractNo ?? null });
  await ex.update(schema.bookings).set({
    role: input.role ?? (clientId === deal.clientId ? "Сам" : null), account: input.account ?? null,
    payerBookingId: input.payerBookingId ?? null, ...(child ? { status: "Дитина" } : {}),
  }).where(eq(schema.bookings.id, b.id));
  await audit(ex, actor, "member.add", "deal", dealId, { bookingId: b.id });
  return b;
}

export type MemberPatch = {
  client?: { displayName?: string; birthDate?: string | null; phone?: string | null; telegram?: string | null; instagram?: string | null };
  passport?: Passport | null;
  booking?: {
    role?: string | null; account?: string | null; paymentScheme?: string | null; plan?: BookingPlan | null; priceEur?: string | null; dueDate?: string | null;
    contractNo?: string | null; contractDate?: string | null; contractUrl?: string | null; payerBookingId?: string | null; seats?: number;
    visaSubmitted?: string | null; visaSubmittedAt?: string | null; visaReceived?: boolean; visaReceivedAt?: string | null;
    extraDays?: string | null; accommodation?: string | null; flyFrom?: string | null; route?: string | null; payMethod?: string | null; comment?: string | null; contractChanges?: string | null;
  };
};

/** Збереження картки учасника одним кліком «Зберегти» (людина + паспорт + бронь) */
export async function saveMember(ex: Executor, actor: Actor, bookingId: string, p: MemberPatch, opts: { passport: boolean }) {
  const b = await ex.query.bookings.findFirst({ where: eq(schema.bookings.id, bookingId) });
  if (!b) throw notFound("Бронь");
  if (p.client) {
    const c = await ex.query.clients.findFirst({ where: eq(schema.clients.id, b.clientId) });
    if (!c) throw notFound("Клієнта");
    const cf = { ...((c.customFields as Record<string, unknown>) ?? {}) };
    for (const k of ["telegram", "instagram"] as const) {
      if (p.client[k] === undefined) continue;
      const v = p.client[k]?.trim();
      if (v) cf[k] = v.startsWith("@") || v.includes("/") ? v : `@${v}`; else delete cf[k];
    }
    const phone = p.client.phone !== undefined ? normalizePhone(p.client.phone) : undefined;
    await ex.update(schema.clients).set({
      ...(p.client.displayName?.trim() ? { displayName: p.client.displayName.trim() } : {}),
      ...(p.client.birthDate !== undefined ? { birthDate: p.client.birthDate || null } : {}),
      ...(phone !== undefined ? { primaryPhone: phone } : {}),
      customFields: cf, updatedAt: new Date(),
    }).where(eq(schema.clients.id, b.clientId));
    if (phone) await addContact(ex, b.clientId, "phone", phone, "manual");
  }
  if (p.passport !== undefined) {
    if (!opts.passport) throw new AppError("forbidden", "Немає права на паспортні дані");
    await savePassport(ex, actor, b.clientId, p.passport);
  }
  if (p.booking) {
    const { role, ...rest } = p.booking;
    const child = role ? CHILD_ROLES.has(role) : false;
    await ex.update(schema.bookings).set({
      ...rest, ...(role !== undefined ? { role } : {}),
      ...(child && b.status !== "Відміна" ? { status: "Дитина" } : {}),
      ...(!child && role !== undefined && b.status === "Дитина" ? { status: "Очікує оплати" } : {}),
      updatedAt: new Date(),
    }).where(eq(schema.bookings.id, bookingId));
    await recomputeBooking(ex, bookingId);
  }
  await audit(ex, actor, "member.update", "booking", bookingId, { client: !!p.client, passport: p.passport !== undefined, booking: p.booking ? Object.keys(p.booking) : [] });
  return { ok: true };
}
