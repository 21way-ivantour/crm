/** Єдина стрічка діалогів (усі месенджери) і повідомлення діалогу */
import { and, asc, desc, eq, inArray, lt, sql, type SQL } from "drizzle-orm";
import { schema, type Executor } from "../db/client";
import { forbidden, notFound } from "../lib/errors";
import { mergeClients } from "./clients";
import type { Actor } from "./audit";
import { canUseChannel, maskClient, type Permissions } from "../lib/permissions";

type U = { id: string; permissions: Permissions };

export async function listInbox(ex: Executor, user: U, f: { platform?: string; accountId?: string; unreadOnly?: boolean; mine?: boolean; kind?: "direct" | "group"; before?: Date; limit?: number; excluded?: "hide" | "only" | "all" } = {}) {
  const conds: (SQL | undefined)[] = [];
  // Контакти «Поза воронкою» в стрічці приховані за замовчуванням і видні за фільтром
  const ex2 = f.excluded ?? "hide";
  if (ex2 === "hide") conds.push(sql`${schema.clients.excludedAt} is null`);
  if (ex2 === "only") conds.push(sql`${schema.clients.excludedAt} is not null`);
  const p = user.permissions;
  if (p.channels !== "*") conds.push(inArray(schema.conversations.channelAccountId, p.channels.length ? p.channels : ["00000000-0000-0000-0000-000000000000"]));
  if (p.scope === "own" || f.mine) conds.push(sql`(${schema.conversations.assignedUserId} = ${user.id} or ${schema.clients.responsibleUserId} = ${user.id})`);
  if (f.platform) conds.push(sql`${schema.channelAccounts.platform} = ${f.platform}`);
  if (f.accountId) conds.push(eq(schema.conversations.channelAccountId, f.accountId));
  if (f.unreadOnly) conds.push(sql`${schema.conversations.unreadCount} > 0`);
  if (f.kind) conds.push(eq(schema.conversations.kind, f.kind));
  if (f.before) conds.push(lt(schema.conversations.lastMessageAt, f.before));
  const rows = await ex.select({
    conversation: schema.conversations,
    account: { id: schema.channelAccounts.id, name: schema.channelAccounts.name, platform: schema.channelAccounts.platform, ownerUserId: schema.channelAccounts.ownerUserId },
    client: { id: schema.clients.id, displayName: schema.clients.displayName, primaryPhone: schema.clients.primaryPhone, excludedAt: schema.clients.excludedAt },
    lastText: sql<string | null>`(select m.text from messages m where m.conversation_id = ${schema.conversations.id} order by m.sent_at desc limit 1)`,
  }).from(schema.conversations)
    .innerJoin(schema.channelAccounts, eq(schema.channelAccounts.id, schema.conversations.channelAccountId))
    .leftJoin(schema.clients, eq(schema.clients.id, schema.conversations.clientId))
    .where(and(...conds))
    .orderBy(sql`${schema.conversations.lastMessageAt} desc nulls last`)
    .limit(Math.min(f.limit ?? 50, 200));
  return rows.map((r) => ({ ...r, client: r.client ? maskClient(p, r.client) : null }));
}

export async function getMessages(ex: Executor, user: U, conversationId: string, opts: { before?: Date; limit?: number } = {}) {
  const conv = await ex.query.conversations.findFirst({ where: eq(schema.conversations.id, conversationId) });
  if (!conv) throw notFound("Діалог");
  if (!canUseChannel(user.permissions, conv.channelAccountId)) throw forbidden();
  const conds = [eq(schema.messages.conversationId, conversationId)];
  if (opts.before) conds.push(lt(schema.messages.sentAt, opts.before));
  const msgs = await ex.select().from(schema.messages).where(and(...conds)).orderBy(desc(schema.messages.sentAt)).limit(Math.min(opts.limit ?? 50, 200));
  const ids = msgs.map((m) => m.id);
  const atts = ids.length ? await ex.select().from(schema.attachments).where(inArray(schema.attachments.messageId, ids)) : [];
  return {
    conversation: conv,
    messages: msgs.reverse().map((m) => ({ ...m, attachments: atts.filter((a) => a.messageId === m.id) })),
  };
}

/** Загальна стрічка клієнта по всіх каналах */
export async function clientTimeline(ex: Executor, clientId: string, limit = 100) {
  return ex.select({ message: schema.messages, platform: schema.channelAccounts.platform, account: schema.channelAccounts.name })
    .from(schema.messages)
    .innerJoin(schema.conversations, eq(schema.conversations.id, schema.messages.conversationId))
    .innerJoin(schema.channelAccounts, eq(schema.channelAccounts.id, schema.conversations.channelAccountId))
    .where(eq(schema.messages.clientId, clientId)).orderBy(asc(schema.messages.sentAt)).limit(limit);
}

export async function markConversationRead(ex: Executor, conversationId: string) {
  const [c] = await ex.update(schema.conversations).set({ unreadCount: 0 }).where(eq(schema.conversations.id, conversationId)).returning();
  if (c?.clientId) await ex.update(schema.deals).set({ unreadCount: 0 }).where(and(eq(schema.deals.clientId, c.clientId), eq(schema.deals.status, "open")));
}

export async function assignConversation(ex: Executor, conversationId: string, userId: string | null) {
  await ex.update(schema.conversations).set({ assignedUserId: userId }).where(eq(schema.conversations.id, conversationId));
}

/**
 * Привʼязати діалог до наявного клієнта (наприклад, менеджер перейшов у Telegram після кваліфікації):
 * картка, створена для цього діалогу, обʼєднується з карткою клієнта (можна скасувати).
 */
export async function linkConversationToClient(ex: Executor, actor: Actor, conversationId: string, clientId: string) {
  const conv = await ex.query.conversations.findFirst({ where: eq(schema.conversations.id, conversationId) });
  if (!conv) throw notFound("Діалог");
  if (conv.clientId === clientId) return null;
  if (!conv.clientId) {
    await ex.update(schema.conversations).set({ clientId }).where(eq(schema.conversations.id, conversationId));
    await ex.update(schema.messages).set({ clientId }).where(eq(schema.messages.conversationId, conversationId));
    if (conv.identityId) await ex.update(schema.channelIdentities).set({ clientId }).where(eq(schema.channelIdentities.id, conv.identityId));
    return null;
  }
  return mergeClients(ex, actor, clientId, conv.clientId, "Діалог привʼязано вручну");
}
