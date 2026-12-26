import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../../../db/client";
import { assertConversationAccess } from "../../../../../domain/access";
import { getMessages } from "../../../../../domain/inbox";
import { queueMessage, sendOne } from "../../../../../domain/outbound";
import { body, handle, qDate, qp, requireUser, type Ctx } from "../../../../../server/http";

export const GET = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "chats", "view");
  return getMessages(db, u, (await assertConversationAccess(db, u, (await ctx.params).id)).id, { before: qDate(req, "before"), limit: Number(qp(req, "limit") ?? 50) });
});

/** Відправка: клієнт інтерфейсу генерує idempotencyKey на кожне повідомлення (повторне натискання - без дубля) */
export const POST = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "chats", "create");
  const b = await body(req, z.object({ text: z.string().min(1).max(4000), idempotencyKey: z.string().min(8).max(100), replyTo: z.string().uuid().nullish() }));
  const conv = await assertConversationAccess(db, u, (await ctx.params).id);
  const ob = await queueMessage(db, u, conv.id, b.text, b.idempotencyKey, b.replyTo);
  if (ob.status === "queued") await sendOne(ob.id).catch(() => null);
  return ob;
});
