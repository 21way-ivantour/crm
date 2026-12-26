/**
 * Відправка з CRM. Повідомлення стає в чергу з ключем idempotency (подвійне натискання не дає дубля),
 * фоновий обробник відправляє його через Zernio/Unipile. Якщо відлуння від месенджера прийшло раніше
 * за відповідь API - запис уже є, ми лише позначаємо автора.
 */
import { and, asc, eq, sql } from "drizzle-orm";
import { db, schema, type Executor } from "../db/client";
import { AppError, forbidden, notFound } from "../lib/errors";
import { canUseChannel, type Permissions } from "../lib/permissions";
import { fileKind, sender } from "../connectors/send";
import type { Provider } from "../connectors/types";
import { dealForOutbound } from "./ingest";
import { refreshSignals } from "./signals";
import { audit } from "./audit";

/** Повідомлення, на яке відповідаємо: його ID у месенджері. Лише з цієї ж розмови */
async function quoteRef(ex: Executor, conv: typeof schema.conversations.$inferSelect, messageId?: string | null) {
  if (!messageId) return null;
  const m = await ex.query.messages.findFirst({ where: eq(schema.messages.id, messageId) });
  if (!m || m.conversationId !== conv.id) throw new AppError("bad_quote", "Відповісти можна лише на повідомлення з цього ж каналу");
  const pmid = (m.meta as { platformMessageId?: unknown } | null)?.platformMessageId;
  return m.source === "zernio" && typeof pmid === "string" && !pmid.startsWith("archive:") ? pmid : m.externalId;
}

export async function queueMessage(ex: Executor, user: { id: string; permissions: Permissions }, conversationId: string, text: string, idempotencyKey: string, replyToMessageId?: string | null) {
  if (!text.trim()) throw new AppError("empty", "Порожнє повідомлення");
  if (text.length > 4000) throw new AppError("too_long", "Повідомлення задовге (до 4000 символів)");
  const conv = await ex.query.conversations.findFirst({ where: eq(schema.conversations.id, conversationId) });
  if (!conv) throw notFound("Діалог");
  if (!canUseChannel(user.permissions, conv.channelAccountId)) throw forbidden();
  if (conv.externalId.startsWith("comments:")) throw new AppError("comment_thread", "На коментар відповідайте кнопками «Відповісти публічно» або «Написати в особисті» під коментарем");
  const ins = await ex.insert(schema.outboundMessages).values({ conversationId, userId: user.id, idempotencyKey, text, replyToExternalId: await quoteRef(ex, conv, replyToMessageId) })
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
    ({ externalId } = await sender().send({ provider: acc.provider as Provider, accountExternalId: acc.externalId, conversationExternalId: conv.externalId, text: ob.text, idempotencyKey: ob.idempotencyKey, replyTo: ob.replyToExternalId }));
  } catch (e) {
    await db.update(schema.outboundMessages).set({ status: "failed", error: String((e as Error).message ?? e).slice(0, 1000) }).where(eq(schema.outboundMessages.id, ob.id));
    return null;
  }
  const now = new Date();
  return db.transaction(async (tx) => {
    const [u] = await tx.update(schema.outboundMessages).set({ status: "sent", externalId, sentAt: now }).where(eq(schema.outboundMessages.id, ob.id)).returning();
    // Відлуння могло прийти раніше за відповідь на відправку (запис 80): тоді це те саме повідомлення - робимо його нашим
    const early = await tx.execute(sql`select id, external_id from messages where conversation_id = ${conv.id} and direction = 'out' and sender_type <> 'user'
        and external_id <> ${externalId} and regexp_replace(btrim(coalesce(text, '')), '\\s+', ' ', 'g') = regexp_replace(btrim(${ob.text ?? ""}::text), '\\s+', ' ', 'g') and sent_at > ${new Date(now.getTime() - 600_000).toISOString()}::timestamptz
      order by sent_at desc limit 1`) as unknown as { id: string; external_id: string }[];
    if (early[0]) {
      await tx.update(schema.messages).set({ senderType: "user", senderUserId: ob.userId, replyToExternalId: sql`coalesce(${schema.messages.replyToExternalId}, ${ob.replyToExternalId})`, meta: sql`coalesce(${schema.messages.meta}, '{}'::jsonb) || ${JSON.stringify({ platformMessageId: early[0].external_id, crmId: externalId })}::jsonb` })
        .where(eq(schema.messages.id, early[0].id));
    } else await tx.insert(schema.messages).values({
      conversationId: conv.id, clientId: conv.clientId, externalId, direction: "out", senderType: "user", senderUserId: ob.userId,
      text: ob.text, sentAt: now, source: acc.provider, replyToExternalId: ob.replyToExternalId,
    }).onConflictDoUpdate({
      target: [schema.messages.conversationId, schema.messages.externalId],
      set: { senderType: "user", senderUserId: ob.userId },
    });
    await tx.update(schema.conversations).set({ lastOutboundAt: now, lastMessageAt: now, unreadCount: 0, assignedUserId: sql`coalesce(${schema.conversations.assignedUserId}, ${ob.userId})` })
      .where(eq(schema.conversations.id, conv.id));
    if (conv.clientId && conv.kind === "direct") { await dealForOutbound(tx, conv.clientId, acc.id, now, ob.userId, ob.text); await refreshSignals(tx, [conv.clientId]); }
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

/**
 * Відповідь на коментар під постом (запис 36): публічно під коментарем або в особисті (один раз, до 7 днів).
 * Відповідь зберігається в тій самій вкладці «Коментарі». idempotencyKey захищає від подвійного натискання.
 */
export async function replyToComment(user: { id: string; permissions: Permissions }, input: { messageId: string; mode: "public" | "private"; text: string; idempotencyKey: string }) {
  const text = input.text.trim();
  if (!text) throw new AppError("empty", "Порожня відповідь");
  const msg = await db.query.messages.findFirst({ where: eq(schema.messages.id, input.messageId) });
  const meta = (msg?.meta ?? null) as Record<string, any> | null;
  if (!msg || meta?.type !== "comment") throw notFound("Коментар");
  const conv = (await db.query.conversations.findFirst({ where: eq(schema.conversations.id, msg.conversationId) }))!;
  if (!canUseChannel(user.permissions, conv.channelAccountId)) throw forbidden();
  const acc = (await db.query.channelAccounts.findFirst({ where: eq(schema.channelAccounts.id, conv.channelAccountId) }))!;
  if (input.mode === "private") {
    if (meta.privateReplyAt) throw new AppError("private_reply_used", "В особисті на цей коментар уже написали - Instagram дозволяє лише одне таке повідомлення");
    if (Date.now() - msg.sentAt.getTime() > 7 * 24 * 3600_000) throw new AppError("private_reply_expired", "Минуло понад 7 днів - написати в особисті з коментаря вже не можна. Відповідайте публічно або напишіть у Direct");
  }
  const existing = await db.query.outboundMessages.findFirst({ where: eq(schema.outboundMessages.idempotencyKey, input.idempotencyKey) });
  if (existing) return existing;
  const [ob] = await db.insert(schema.outboundMessages).values({
    conversationId: conv.id, userId: user.id, idempotencyKey: input.idempotencyKey, text, attachments: [{ commentReply: input.mode, messageId: msg.id }],
  }).returning();
  const s = sender();
  if (!s.replyComment) throw new AppError("unsupported", "Відповідь на коментар не підтримується");
  let externalId: string;
  try {
    ({ externalId } = await s.replyComment({
      provider: acc.provider as Provider, accountExternalId: acc.externalId, mode: input.mode,
      postId: String(meta.postId ?? meta.platformPostId ?? ""), commentId: String(meta.commentId), text, idempotencyKey: input.idempotencyKey,
    }));
  } catch (e) {
    await db.update(schema.outboundMessages).set({ status: "failed", error: String((e as Error).message ?? e).slice(0, 1000) }).where(eq(schema.outboundMessages.id, ob!.id));
    throw new AppError("send_failed", `Не вдалося відповісти: ${String((e as Error).message ?? e).slice(0, 200)}`, 502);
  }
  const now = new Date();
  return db.transaction(async (tx) => {
    const [u] = await tx.update(schema.outboundMessages).set({ status: "sent", externalId, sentAt: now }).where(eq(schema.outboundMessages.id, ob!.id)).returning();
    await tx.insert(schema.messages).values({
      conversationId: conv.id, clientId: conv.clientId, externalId: `reply:${externalId}`, direction: "out", senderType: "user", senderUserId: user.id,
      text, sentAt: now, source: acc.provider, meta: { type: "comment_reply", mode: input.mode, commentId: meta.commentId, replyToMessageId: msg.id },
    }).onConflictDoNothing();
    if (input.mode === "private") {
      await tx.update(schema.messages).set({ meta: { ...meta, privateReplyAt: now.toISOString() } }).where(eq(schema.messages.id, msg.id));
    }
    await tx.update(schema.conversations).set({ lastOutboundAt: now, lastMessageAt: now, unreadCount: 0 }).where(eq(schema.conversations.id, conv.id));
    if (conv.clientId) { await dealForOutbound(tx, conv.clientId, acc.id, now, user.id); await refreshSignals(tx, [conv.clientId]); }
    await audit(tx, { userId: user.id }, "comment.reply", "conversation", conv.id, { mode: input.mode });
    return u;
  });
}

/**
 * Файл клієнту (запис 64): PDF, програма туру, фото, візові документи. Відправляється одразу, без черги:
 * файл проходить через CRM до посередника і ніде в CRM не зберігається (правило «медиа не храним»).
 */
export async function sendFileNow(user: { id: string; permissions: Permissions }, conversationId: string, file: { data: Buffer; name: string; type: string }, caption: string | null, idempotencyKey: string, replyToMessageId?: string | null) {
  const conv = await db.query.conversations.findFirst({ where: eq(schema.conversations.id, conversationId) });
  if (!conv) throw notFound("Діалог");
  if (!canUseChannel(user.permissions, conv.channelAccountId)) throw forbidden();
  if (conv.externalId.startsWith("comments:")) throw new AppError("comment_thread", "Файл можна надіслати лише в особисті повідомлення");
  const acc = (await db.query.channelAccounts.findFirst({ where: eq(schema.channelAccounts.id, conv.channelAccountId) }))!;
  const s = sender();
  if (!s.sendFile) throw new AppError("not_supported", "Відправка файлів не налаштована");
  const replyTo = await quoteRef(db, conv, replyToMessageId);
  let r: { externalId: string; url: string | null };
  try {
    r = await s.sendFile({ provider: acc.provider as Provider, accountExternalId: acc.externalId, conversationExternalId: conv.externalId, caption, file, idempotencyKey, replyTo });
  } catch (e) {
    throw new AppError("provider_error", `Файл не відправився: ${String((e as Error).message ?? e).slice(0, 300)}`);
  }
  const now = new Date();
  return db.transaction(async (tx) => {
    const [m] = await tx.insert(schema.messages).values({
      conversationId: conv.id, clientId: conv.clientId, externalId: r.externalId, direction: "out", senderType: "user", senderUserId: user.id,
      text: caption, sentAt: now, source: acc.provider, replyToExternalId: replyTo,
    }).onConflictDoUpdate({ target: [schema.messages.conversationId, schema.messages.externalId], set: { senderType: "user", senderUserId: user.id } }).returning();
    const has = await tx.select({ id: schema.attachments.id }).from(schema.attachments).where(eq(schema.attachments.messageId, m!.id)).limit(1);
    if (!has[0]) {
      await tx.insert(schema.attachments).values({
        messageId: m!.id, clientId: conv.clientId, kind: fileKind(file.type), originalUrl: r.url, mime: file.type, sizeBytes: file.data.length, fileName: file.name, status: "remote",
      });
    }
    await tx.update(schema.conversations).set({ lastOutboundAt: now, lastMessageAt: now, unreadCount: 0 }).where(eq(schema.conversations.id, conv.id));
    if (conv.clientId && conv.kind === "direct") { await dealForOutbound(tx, conv.clientId, acc.id, now, user.id); await refreshSignals(tx, [conv.clientId]); }
    await audit(tx, { userId: user.id }, "message.file", "conversation", conv.id, { name: file.name, size: file.data.length });
    return m!;
  });
}
