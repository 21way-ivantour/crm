/**
 * Екран «Проблеми»: що зламалося або потребує уваги людини.
 * Кожен пункт - зрозумілим текстом українською, з кількістю і посиланням на сутність.
 */
import { and, eq, gte, lt, sql } from "drizzle-orm";
import { schema, type Executor } from "../db/client";
import { MAX_ATTEMPTS } from "./events";

export type Target = { clientId: string; dealId: string | null; name: string; dealTitle?: string | null; stage?: string | null; responsible?: string | null; lastAt?: string | null };
export type Problem = { code: string; severity: "high" | "medium" | "low"; title: string; count: number; sample?: unknown[]; targets?: Target[] };

/** Угоди/клієнти, яких стосується проблема (запис 51) - щоб відкрити їх усі вкладками */
async function targetsFor(ex: Executor, where: ReturnType<typeof sql>, limit = 300): Promise<Target[]> {
  const rows = await ex.execute(sql`select x."clientId", x.name, x."dealId", x."lastAt",
      d.title as "dealTitle", st.name as stage, u.full_name as responsible
    from (select c.id as "clientId", c.display_name as name, c.last_activity_at as "lastAt",
        (select d.id from deals d where d.client_id = c.id and d.deleted_at is null order by (d.status = 'open') desc, d.last_activity_at desc limit 1) as "dealId"
      from clients c where c.deleted_at is null and ${where} order by c.last_activity_at asc nulls last limit ${limit}) x
    left join deals d on d.id = x."dealId" left join stages st on st.id = d.stage_id left join users u on u.id = d.responsible_user_id
    order by x."lastAt" asc nulls last`);
  return rows as unknown as Target[];
}

export async function getProblems(ex: Executor, now = new Date()): Promise<Problem[]> {
  const out: Problem[] = [];
  const count = async (q: Promise<{ n: number }[]>) => (await q)[0]?.n ?? 0;

  const failedEvents = await ex.select({ id: schema.inboundEvents.id, provider: schema.inboundEvents.provider, error: schema.inboundEvents.error })
    .from(schema.inboundEvents).where(and(eq(schema.inboundEvents.status, "error"), gte(schema.inboundEvents.attempts, MAX_ATTEMPTS))).limit(20);
  if (failedEvents.length) out.push({ code: "events_failed", severity: "high", title: "Вхідні події не вдалося обробити (повідомлення могли не потрапити в CRM)", count: failedEvents.length, sample: failedEvents });

  const failedOut = await ex.select({ id: schema.outboundMessages.id, error: schema.outboundMessages.error, conversationId: schema.outboundMessages.conversationId,
    clientId: sql<string | null>`(select cv.client_id from conversations cv where cv.id = ${schema.outboundMessages.conversationId})` })
    .from(schema.outboundMessages).where(eq(schema.outboundMessages.status, "failed")).limit(20);
  if (failedOut.length) out.push({ code: "outbound_failed", severity: "high", title: "Повідомлення з CRM не відправилися клієнтам", count: failedOut.length, sample: failedOut,
    targets: await targetsFor(ex, sql`c.id in (select cv.client_id from outbound_messages o join conversations cv on cv.id = o.conversation_id where o.status = 'failed')`) });

  const silent = await ex.select({ id: schema.channelAccounts.id, name: schema.channelAccounts.name, lastEventAt: schema.channelAccounts.lastEventAt })
    .from(schema.channelAccounts)
    .where(and(eq(schema.channelAccounts.isActive, true), sql`(${schema.channelAccounts.lastEventAt} is null or ${schema.channelAccounts.lastEventAt} < ${new Date(now.getTime() - 24 * 3600_000).toISOString()}::timestamptz)`));
  if (silent.length) out.push({ code: "channel_silent", severity: "medium", title: "Канали без жодної події понад добу (можливо, відʼєднався акаунт)", count: silent.length, sample: silent });

  const unanswered = await count(ex.select({ n: sql<number>`count(*)::int` }).from(schema.conversations).where(and(
    eq(schema.conversations.kind, "direct"),
    lt(schema.conversations.lastInboundAt, new Date(now.getTime() - 60 * 60_000)),
    sql`(${schema.conversations.lastOutboundAt} is null or ${schema.conversations.lastOutboundAt} < ${schema.conversations.lastInboundAt})`,
    gte(schema.conversations.lastInboundAt, new Date(now.getTime() - 7 * 86400_000)),
    sql`not exists (select 1 from clients c where c.id = ${schema.conversations.clientId} and c.excluded_at is not null)`,
  )));
  if (unanswered) out.push({ code: "unanswered", severity: "medium", title: "Клієнти чекають відповіді понад годину", count: unanswered,
    targets: await targetsFor(ex, sql`exists (select 1 from conversations cv where cv.client_id = c.id and cv.kind = 'direct'
      and cv.last_inbound_at < ${new Date(now.getTime() - 60 * 60_000).toISOString()}::timestamptz
      and cv.last_inbound_at >= ${new Date(now.getTime() - 7 * 86400_000).toISOString()}::timestamptz
      and (cv.last_outbound_at is null or cv.last_outbound_at < cv.last_inbound_at)) and c.excluded_at is null`) });

  const dups = await count(ex.select({ n: sql<number>`count(*)::int` }).from(schema.duplicateSuggestions).where(eq(schema.duplicateSuggestions.status, "open")));
  if (dups) out.push({ code: "duplicates", severity: "low", title: "Можливі дублі клієнтів - перевірте й обʼєднайте", count: dups,
    targets: await targetsFor(ex, sql`exists (select 1 from duplicate_suggestions s where s.status = 'open' and (s.client_a = c.id or s.client_b = c.id))`) });

  const files = await count(ex.select({ n: sql<number>`count(*)::int` }).from(schema.attachments).where(eq(schema.attachments.status, "failed")));
  if (files) out.push({ code: "files_failed", severity: "low", title: "Файли з переписки не вдалося зберегти", count: files });

  const noResponsible = await count(ex.select({ n: sql<number>`count(*)::int` }).from(schema.deals)
    .where(and(eq(schema.deals.status, "open"), sql`${schema.deals.responsibleUserId} is null`, sql`${schema.deals.deletedAt} is null`,
      gte(schema.deals.lastActivityAt, new Date(now.getTime() - 30 * 86400_000)),
      sql`not exists (select 1 from clients c where c.id = ${schema.deals.clientId} and c.excluded_at is not null)`)));
  if (noResponsible) out.push({ code: "deals_unassigned", severity: "low", title: "Відкриті угоди без відповідального (активні за 30 днів)", count: noResponsible,
    targets: await targetsFor(ex, sql`exists (select 1 from deals d where d.client_id = c.id and d.status = 'open' and d.responsible_user_id is null and d.deleted_at is null
      and d.last_activity_at >= ${new Date(now.getTime() - 30 * 86400_000).toISOString()}::timestamptz) and c.excluded_at is null`) });

  // Переписка, історію якої не вдалося завантажити за 5 спроб (запис 65)
  const histFailed = await count(ex.select({ n: sql<number>`count(*)::int` }).from(schema.conversations)
    .where(and(gte(schema.conversations.historyAttempts, 5), eq(schema.conversations.isChannel, false))));
  if (histFailed) out.push({ code: "history_failed", severity: "medium", title: "Не вдалося завантажити стару переписку частини чатів (групи - кнопка «Завантажити заново» на «Інтеграціях»)", count: histFailed,
    targets: await targetsFor(ex, sql`exists (select 1 from conversations cv where cv.client_id = c.id and cv.history_attempts >= 5 and cv.is_channel = false)`) });

  // Паспорт закінчується: протягом 6 місяців або раніше ніж через 6 місяців після повернення з туру, на який є бронь
  const passWhere = sql`c.passport_valid_until is not null and c.excluded_at is null and (
      c.passport_valid_until < (${now.toISOString().slice(0, 10)}::date + interval '6 months')
      or exists (select 1 from bookings b join departures dp on dp.id = b.departure_id
        where b.client_id = c.id and b.cancelled_at is null and dp.end_date >= ${now.toISOString().slice(0, 10)}::date
          and c.passport_valid_until < (dp.end_date + interval '6 months')))`;
  const passport = await count(ex.execute(sql`select count(*)::int as n from clients c where c.deleted_at is null and ${passWhere}`) as unknown as Promise<{ n: number }[]>);
  if (passport) out.push({ code: "passport_expiring", severity: "medium", title: "Закінчується паспорт - нагадайте клієнту оновити", count: passport,
    targets: await targetsFor(ex, passWhere) });

  return out;
}
