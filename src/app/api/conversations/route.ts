import type { NextRequest } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { db, schema } from "../../../db/client";
import { canUseChannel } from "../../../lib/permissions";
import { handle, qp, requireUser } from "../../../server/http";

/** Групи (запис 61): групи заїздів у Telegram та інші групові чати. Telegram-канали не показуються. */
export const GET = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "chats", "view");
  const q = (qp(req, "q") ?? "").trim().toLowerCase();
  const rows = await db.select({
    id: schema.conversations.id, title: schema.conversations.title, lastMessageAt: schema.conversations.lastMessageAt,
    unreadCount: schema.conversations.unreadCount, channelAccountId: schema.conversations.channelAccountId,
    accountName: schema.channelAccounts.name, platform: schema.channelAccounts.platform,
  }).from(schema.conversations)
    .innerJoin(schema.channelAccounts, eq(schema.channelAccounts.id, schema.conversations.channelAccountId))
    .where(and(eq(schema.conversations.kind, "group"), eq(schema.conversations.isChannel, false)))
    .orderBy(desc(schema.conversations.lastMessageAt)).limit(1000);
  return rows.filter((r) => canUseChannel(u.permissions, r.channelAccountId) && (!q || (r.title ?? "").toLowerCase().includes(q)));
});
