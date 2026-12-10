/**
 * Відправка з CRM. Повідомлення стає в чергу з ключем idempotency (подвійне натискання не дає дубля),
 * фоновий обробник відправляє його через Zernio/Unipile. Якщо відлуння від месенджера прийшло раніше
 * за відповідь API - запис уже є, ми лише позначаємо автора.
 */
import { and, asc, eq, sql } from "drizzle-orm";
import { db, schema, type Executor } from "../db/client";
import { AppError, forbidden, notFound } from "../lib/errors";
import { canUseChannel, type Permissions } from "../lib/permissions";
import { sender } from "../connectors/send";
import type { Provider } from "../connectors/types";
import { onManagerReply, findOpenDeal } from "./deals";
import { PIPELINES } from "./refs";
import { audit } from "./audit";

export async function queueMessage(ex: Executor, user: { id: string; permissions: Permissions }, conversationId: string, text: string, idempotencyKey: string) {
  if (!text.trim()) throw new AppError("empty", "Порожнє повідомлення");
  if (text.length > 4000) throw new AppError("too_long", "Повідомлення задовге (до 4000 символів)");
  const conv = await ex.query.conversations.findFirst({ where: eq(schema.conversations.id, conversationId) });
  if (!conv) throw notFound("Діалог");
  if (!canUseChannel(user.permissions, conv.channelAccountId)) throw forbidden();
  const ins = await ex.insert(schema.outboundMessages).values({ conversationId, userId: user.id, idempotencyKey, text })
    .onConflictDoNothing().returning();
  if (ins[0]) {
    await audit(ex, { userId: user.id }, "message.queue", "conversation", conversationId);
    return ins[0];
  }
  return (await ex.query.outboundMessages.findFirst({ where: eq(schema.outboundMessages.idempotencyKey, idempotencyKey) }))!;
}

export async function sendOne(outboundId: string) {
  const ob = await db.query.outboundMessages.findFirst({ where: eq(schema.outboundMessages.id, outboundId) });
  if (!ob || ob.status !== "queued") return ob;
  const conv = (await db.query.conversations.findFirst({ where: eq(schema.conversations.id, ob.conversationId) }))!;
  const acc = (await db.query.channelAccounts.findFirst({ where: eq(schema.channelAccounts.id, conv.channelAccountId) }))!;
  let externalId: string;
  try {
    ({ externalId } = await sender().send({ provider: acc.provider as Provider, accountExternalId: acc.externalId, conversationExternalId: conv.externalId, text: ob.text }));
  } catch (e) {
    await db.update(schema.outboundMessages).set({ status: "failed", error: String((e as Error).message ?? e).slice(0, 1000) }).where(eq(schema.outboundMessages.id, ob.id));
    return null;
  }
  const now = new Date();
  return db.transaction(async (tx) => {
    const [u] = await tx.update(schema.outboundMessages).set({ status: "sent", externalId, sentAt: now }).where(eq(schema.outboundMessages.id, ob.id)).returning();
    await tx.insert(schema.messages).values({
      conversationId: conv.id, clientId: conv.clientId, externalId, direction: "out", senderType: "user", senderUserId: ob.userId,
      text: ob.text, sentAt: now, source: acc.provider,
    }).onConflictDoUpdate({
      target: [schema.messages.conversationId, schema.messages.externalId],
      set: { senderType: "user", senderUserId: ob.userId },
    });
    await tx.update(schema.conversations).set({ lastOutboundAt: now, lastMessageAt: now, unreadCount: 0, assignedUserId: sql`coalesce(${schema.conversations.assignedUserId}, ${ob.userId})` })
      .where(eq(schema.conversations.id, conv.id));
    if (conv.clientId && conv.kind === "direct") {
      const open = await findOpenDeal(tx, conv.clientId, PIPELINES.main);
      if (open) await onManagerReply(tx, open.id, now, ob.userId);
    }
    return u;
  });
}

export async function sendQueued(limit = 20) {
  const rows = await db.select({ id: schema.outboundMessages.id }).from(schema.outboundMessages)
    .where(eq(schema.outboundMessages.status, "queued")).orderBy(asc(schema.outboundMessages.createdAt)).limit(limit);
  for (const r of rows) await sendOne(r.id);
  return rows.length;
}

/** Повторити відправку, що не вдалася */
export async function retryOutbound(ex: Executor, id: string) {
  await ex.update(schema.outboundMessages).set({ status: "queued", error: null }).where(and(eq(schema.outboundMessages.id, id), eq(schema.outboundMessages.status, "failed")));
}
