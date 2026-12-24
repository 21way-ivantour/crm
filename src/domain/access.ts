/**
 * Доступ до конкретної людини, угоди чи розмови. Списки обмежує scopeConds, а тут - відкриття за прямим посиланням:
 * роль «лише свої» або «лише свої воронки» не відкриє чужу картку, навіть якщо знає її адресу.
 * Людина «своя», якщо користувач за неї відповідає або має з нею видиму йому угоду.
 */
import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import { schema, type Executor } from "../db/client";
import { AppError, forbidden, notFound } from "../lib/errors";
import { canUseChannel, type Permissions } from "../lib/permissions";
import { resolveClientId } from "./clients";
import { scopeConds } from "./deals";

type U = { id: string; permissions: Permissions };

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const checkId = (id: string, what: string) => { if (!UUID.test(id)) throw notFound(what); };

export const isRestricted = (p: Permissions) => p.scope === "own" || p.pipelines !== "*";

/** Умова для списків людей (таблиця clients у запиті); null - обмежень немає */
export async function clientScope(ex: Executor, user: U): Promise<SQL | null> {
  if (!isRestricted(user.permissions)) return null;
  const conds = await scopeConds(ex, user);
  return sql`(${schema.clients.responsibleUserId} = ${user.id} or exists (select 1 from ${schema.deals}
    where ${and(eq(schema.deals.clientId, schema.clients.id), isNull(schema.deals.deletedAt), ...conds)}))`;
}

/** Повертає ID головної картки (якщо цю обʼєднано) або відмовляє в доступі */
export async function assertClientAccess(ex: Executor, user: U, rawClientId: string): Promise<string> {
  checkId(rawClientId, "Клієнта");
  const id = await resolveClientId(ex, rawClientId);
  const scope = await clientScope(ex, user);
  if (scope) {
    const [ok] = await ex.select({ id: schema.clients.id }).from(schema.clients).where(and(eq(schema.clients.id, id), scope)).limit(1);
    if (!ok) throw forbidden();
  }
  return id;
}

export async function assertDealAccess(ex: Executor, user: U, dealId: string): Promise<string> {
  checkId(dealId, "Угоду");
  if (isRestricted(user.permissions)) {
    const [ok] = await ex.select({ id: schema.deals.id }).from(schema.deals).where(and(eq(schema.deals.id, dealId), ...(await scopeConds(ex, user)))).limit(1);
    if (!ok) throw forbidden();
  }
  return dealId;
}

/** Розмова: і дозволений канал, і доступна людина */
export async function assertConversationAccess(ex: Executor, user: U, conversationId: string) {
  checkId(conversationId, "Діалог");
  const conv = await ex.query.conversations.findFirst({ where: eq(schema.conversations.id, conversationId) });
  if (!conv) throw notFound("Діалог");
  if (!canUseChannel(user.permissions, conv.channelAccountId)) throw forbidden();
  if (conv.clientId) await assertClientAccess(ex, user, conv.clientId);
  else if (isRestricted(user.permissions)) throw forbidden();
  return conv;
}

export async function assertBookingAccess(ex: Executor, user: U, bookingId: string): Promise<string> {
  checkId(bookingId, "Бронь");
  if (isRestricted(user.permissions)) {
    const b = await ex.query.bookings.findFirst({ where: eq(schema.bookings.id, bookingId), columns: { clientId: true, dealId: true } });
    if (!b) throw notFound("Бронь");
    if (b.dealId) await assertDealAccess(ex, user, b.dealId); else await assertClientAccess(ex, user, b.clientId);
  }
  return bookingId;
}

/** Документ: доступна людина або угода, з якої його додали (квиток дружини в угоді чоловіка) */
export async function assertDocumentAccess(ex: Executor, user: U, d: { clientId: string; dealId: string | null }) {
  if (d.dealId) {
    try { await assertDealAccess(ex, user, d.dealId); return; } catch { /* угода чужа - вирішує доступ до людини */ }
  }
  await assertClientAccess(ex, user, d.clientId);
}

/** Задача: своя, поставлена собою або по доступній людині */
export async function assertTaskAccess(ex: Executor, user: U, taskId: string): Promise<string> {
  checkId(taskId, "Задачу");
  if (isRestricted(user.permissions)) {
    const t = await ex.query.tasks.findFirst({ where: eq(schema.tasks.id, taskId) });
    if (!t) throw notFound("Задачу");
    if (t.assigneeUserId !== user.id && t.createdByUserId !== user.id) {
      if (t.dealId) await assertDealAccess(ex, user, t.dealId);
      else if (t.clientId) await assertClientAccess(ex, user, t.clientId);
      else throw forbidden();
    }
  }
  return taskId;
}

/** Дії відразу з багатьма людьми (масова обробка дублів, скасування обʼєднання) - лише без обмежень «лише свої» */
export function assertFullScope(user: U) {
  if (isRestricted(user.permissions)) throw new AppError("forbidden", "Ця дія доступна лише тим, хто бачить усіх клієнтів", 403);
}
