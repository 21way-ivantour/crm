/** Повідомлення діалогу і прочитання (окремого розділу «Чати» немає - запис 26) */
import { and, desc, eq, lt, sql } from "drizzle-orm";
import { schema, type Executor } from "../db/client";
import { forbidden, notFound } from "../lib/errors";
import { canUseChannel, type Permissions } from "../lib/permissions";
import { withExtras } from "./messageView";

type U = { id: string; permissions: Permissions };

export async function getMessages(ex: Executor, user: U, conversationId: string, opts: { before?: Date; limit?: number } = {}) {
  const conv = await ex.query.conversations.findFirst({ where: eq(schema.conversations.id, conversationId) });
  if (!conv) throw notFound("Діалог");
  if (!canUseChannel(user.permissions, conv.channelAccountId)) throw forbidden();
  const conds = [eq(schema.messages.conversationId, conversationId), sql`(${schema.messages.meta}->>'dupOf') is null`];
  if (opts.before) conds.push(lt(schema.messages.sentAt, opts.before));
  const msgs = await ex.select().from(schema.messages).where(and(...conds)).orderBy(desc(schema.messages.sentAt)).limit(Math.min(opts.limit ?? 50, 200));
  return {
    conversation: conv,
    messages: await withExtras(ex, msgs.reverse()),
  };
}

export async function markConversationRead(ex: Executor, conversationId: string) {
  const [c] = await ex.update(schema.conversations).set({ unreadCount: 0 }).where(eq(schema.conversations.id, conversationId)).returning();
  if (c?.clientId) await ex.update(schema.deals).set({ unreadCount: 0 }).where(and(eq(schema.deals.clientId, c.clientId), eq(schema.deals.status, "open")));
}
