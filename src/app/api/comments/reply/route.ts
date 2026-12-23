import type { NextRequest } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { db, schema } from "../../../../db/client";
import { assertConversationAccess } from "../../../../domain/access";
import { replyToComment } from "../../../../domain/outbound";
import { notFound } from "../../../../lib/errors";
import { body, handle, requireUser } from "../../../../server/http";

/** Відповідь на коментар під постом: mode=public - під коментарем, mode=private - в особисті (один раз, до 7 днів) */
export const POST = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "chats", "create");
  const b = await body(req, z.object({
    messageId: z.string().uuid(), mode: z.enum(["public", "private"]), text: z.string().min(1).max(2000), idempotencyKey: z.string().min(8).max(100),
  }));
  const m = await db.query.messages.findFirst({ where: eq(schema.messages.id, b.messageId), columns: { conversationId: true } });
  if (!m) throw notFound("Коментар");
  await assertConversationAccess(db, u, m.conversationId);
  return replyToComment(u, b);
});
