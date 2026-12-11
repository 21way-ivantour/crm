/**
 * Екран «Проблеми»: що зламалося або потребує уваги людини.
 * Кожен пункт - зрозумілим текстом українською, з кількістю і посиланням на сутність.
 */
import { and, eq, gte, lt, sql } from "drizzle-orm";
import { schema, type Executor } from "../db/client";
import { MAX_ATTEMPTS } from "./events";

export type Problem = { code: string; severity: "high" | "medium" | "low"; title: string; count: number; sample?: unknown[] };

export async function getProblems(ex: Executor, now = new Date()): Promise<Problem[]> {
  const out: Problem[] = [];
  const count = async (q: Promise<{ n: number }[]>) => (await q)[0]?.n ?? 0;

  const failedEvents = await ex.select({ id: schema.inboundEvents.id, provider: schema.inboundEvents.provider, error: schema.inboundEvents.error })
    .from(schema.inboundEvents).where(and(eq(schema.inboundEvents.status, "error"), gte(schema.inboundEvents.attempts, MAX_ATTEMPTS))).limit(20);
  if (failedEvents.length) out.push({ code: "events_failed", severity: "high", title: "Вхідні події не вдалося обробити (повідомлення могли не потрапити в CRM)", count: failedEvents.length, sample: failedEvents });

  const failedOut = await ex.select({ id: schema.outboundMessages.id, error: schema.outboundMessages.error, conversationId: schema.outboundMessages.conversationId,
    clientId: sql<string | null>`(select cv.client_id from conversations cv where cv.id = ${schema.outboundMessages.conversationId})` })
    .from(schema.outboundMessages).where(eq(schema.outboundMessages.status, "failed")).limit(20);
  if (failedOut.length) out.push({ code: "outbound_failed", severity: "high", title: "Повідомлення з CRM не відправилися клієнтам", count: failedOut.length, sample: failedOut });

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
  if (unanswered) out.push({ code: "unanswered", severity: "medium", title: "Клієнти чекають відповіді понад годину", count: unanswered });

  const dups = await count(ex.select({ n: sql<number>`count(*)::int` }).from(schema.duplicateSuggestions).where(eq(schema.duplicateSuggestions.status, "open")));
  if (dups) out.push({ code: "duplicates", severity: "low", title: "Можливі дублі клієнтів - перевірте й обʼєднайте", count: dups });

  const files = await count(ex.select({ n: sql<number>`count(*)::int` }).from(schema.attachments).where(eq(schema.attachments.status, "failed")));
  if (files) out.push({ code: "files_failed", severity: "low", title: "Файли з переписки не вдалося зберегти", count: files });

  const noResponsible = await count(ex.select({ n: sql<number>`count(*)::int` }).from(schema.deals)
    .where(and(eq(schema.deals.status, "open"), sql`${schema.deals.responsibleUserId} is null`, sql`${schema.deals.deletedAt} is null`,
      sql`not exists (select 1 from clients c where c.id = ${schema.deals.clientId} and c.excluded_at is not null)`)));
  if (noResponsible) out.push({ code: "deals_unassigned", severity: "low", title: "Відкриті угоди без відповідального", count: noResponsible });

  return out;
}
