import type { NextRequest } from "next/server";
import { inArray, sql } from "drizzle-orm";
import { db, schema } from "../../../../db/client";
import { handle, qp, requireUser } from "../../../../server/http";

/** Непрочитані повідомлення по клієнтах - для значків на вкладках */
export const GET = handle(async (req: NextRequest) => {
  await requireUser(req, "chats", "view");
  const ids = (qp(req, "ids") ?? "").split(",").filter((x) => /^[0-9a-f-]{36}$/.test(x)).slice(0, 50);
  if (!ids.length) return {};
  const rows = await db.select({ clientId: schema.conversations.clientId, n: sql<number>`sum(${schema.conversations.unreadCount})::int` })
    .from(schema.conversations).where(inArray(schema.conversations.clientId, ids)).groupBy(schema.conversations.clientId);
  return Object.fromEntries(rows.map((r) => [r.clientId, r.n]));
});
