import type { NextRequest } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { db, schema } from "../../../../db/client";
import { audit } from "../../../../domain/audit";
import { unipileDeleteMessage, unipileModifyMessage } from "../../../../connectors/unipileApi";
import { AppError, forbidden, notFound } from "../../../../lib/errors";
import { canUseChannel } from "../../../../lib/permissions";
import { actorOf, body, handle, requireUser, type Ctx } from "../../../../server/http";

/**
 * Зміна і видалення нашого повідомлення з CRM з синхронізацією в Telegram (запис 57).
 * Instagram/Facebook/WhatsApp змінювати чи видаляти надіслане через API не дозволяють.
 */
async function load(req: NextRequest, id: string) {
  const u = await requireUser(req, "chats", "create");
  const rows = await db.select({ m: schema.messages, c: schema.conversations, a: schema.channelAccounts }).from(schema.messages)
    .innerJoin(schema.conversations, eq(schema.conversations.id, schema.messages.conversationId))
    .innerJoin(schema.channelAccounts, eq(schema.channelAccounts.id, schema.conversations.channelAccountId))
    .where(eq(schema.messages.id, id)).limit(1);
  const r = rows[0];
  if (!r) throw notFound("Повідомлення");
  if (!canUseChannel(u.permissions, r.a.id)) throw forbidden();
  if (r.m.direction !== "out") throw new AppError("bad_request", "Змінити чи видалити можна лише наше повідомлення");
  if (r.a.provider !== "unipile") throw new AppError("bad_request", "Змінювати й видаляти надіслане можна лише в Telegram");
  if (r.m.deletedAt) throw new AppError("bad_request", "Повідомлення вже видалено");
  return { u, ...r };
}

export const PATCH = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const { u, m, c, a } = await load(req, (await ctx.params).id);
  const b = await body(req, z.object({ text: z.string().min(1).max(4000) }));
  try { await unipileModifyMessage(a.externalId, c.externalId, m.externalId, b.text); }
  catch (e) { throw new AppError("provider_error", `Telegram не прийняв зміну: ${(e as Error).message.slice(0, 200)}`); }
  await db.update(schema.messages).set({ text: b.text, editedAt: new Date() }).where(eq(schema.messages.id, m.id));
  await audit(db, actorOf(u, req), "message.edit", "message", m.id, {});
  return { ok: true };
});

export const DELETE = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const { u, m, c, a } = await load(req, (await ctx.params).id);
  try { await unipileDeleteMessage(a.externalId, c.externalId, m.externalId); }
  catch (e) { throw new AppError("provider_error", `Telegram не видалив повідомлення: ${(e as Error).message.slice(0, 200)}`); }
  await db.update(schema.messages).set({ deletedAt: new Date() }).where(eq(schema.messages.id, m.id));
  await audit(db, actorOf(u, req), "message.delete", "message", m.id, {});
  return { ok: true };
});
