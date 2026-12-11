/** Повідомлення діалогу, прочитання, привʼязка діалогу до клієнта (окремого розділу «Чати» більше немає - запис 26) */
import { and, asc, desc, eq, inArray, lt } from "drizzle-orm";
import { schema, type Executor } from "../db/client";
import { forbidden, notFound } from "../lib/errors";
import { mergeClients } from "./clients";
import type { Actor } from "./audit";
import { canUseChannel, maskClient, type Permissions } from "../lib/permissions";

type U = { id: string; permissions: Permissions };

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
