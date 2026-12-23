import type { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db, schema } from "../../../../../db/client";
import { assertConversationAccess } from "../../../../../domain/access";
import { retryOutbound, sendOne } from "../../../../../domain/outbound";
import { notFound } from "../../../../../lib/errors";
import { handle, requireUser, uuid, type Ctx } from "../../../../../server/http";

export const POST = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "chats", "create");
  const id = uuid.parse((await ctx.params).id);
  const ob = await db.query.outboundMessages.findFirst({ where: eq(schema.outboundMessages.id, id), columns: { conversationId: true } });
  if (!ob) throw notFound("Повідомлення");
  await assertConversationAccess(db, u, ob.conversationId);
  await retryOutbound(db, id);
  return sendOne(id);
});
