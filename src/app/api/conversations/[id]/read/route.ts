import type { NextRequest } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { db, schema } from "../../../../../db/client";
import { markConversationRead } from "../../../../../domain/inbox";
import { unipileMarkRead } from "../../../../../connectors/unipileApi";
import { handle, requireUser, type Ctx } from "../../../../../server/http";

export const POST = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  await requireUser(req, "chats", "view");
  const id = (await ctx.params).id;
  const conv = await db.query.conversations.findFirst({ where: eq(schema.conversations.id, id) });
  await markConversationRead(db, id);
  // Прочитано в CRM - прочитано і в Telegram менеджера (запис 57); у фоні, помилка не заважає CRM
  if (conv && conv.unreadCount > 0) {
    const acc = await db.query.channelAccounts.findFirst({ where: eq(schema.channelAccounts.id, conv.channelAccountId) });
    if (acc?.provider === "unipile") {
      const last = await db.query.messages.findFirst({ where: and(eq(schema.messages.conversationId, id), eq(schema.messages.direction, "in")), orderBy: desc(schema.messages.sentAt) });
      void unipileMarkRead(acc.externalId, conv.externalId, last?.externalId ?? null).catch(() => {});
    }
  }
  return { ok: true };
});
