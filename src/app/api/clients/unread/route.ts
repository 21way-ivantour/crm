import type { NextRequest } from "next/server";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "../../../../db/client";
import { clientScope } from "../../../../domain/access";
import { handle, qp, requireUser } from "../../../../server/http";

/** Непрочитані повідомлення по клієнтах - для значків на вкладках */
export const GET = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "chats", "view");
  const ids = (qp(req, "ids") ?? "").split(",").filter((x) => /^[0-9a-f-]{36}$/.test(x)).slice(0, 50);
  if (!ids.length) return {};
  const rows = await db.select({ clientId: schema.conversations.clientId, n: sql<number>`sum(${schema.conversations.unreadCount})::int` })
    .from(schema.conversations).innerJoin(schema.clients, eq(schema.clients.id, schema.conversations.clientId))
    .where(and(inArray(schema.conversations.clientId, ids), (await clientScope(db, u)) ?? undefined)).groupBy(schema.conversations.clientId);
  return Object.fromEntries(rows.map((r) => [r.clientId, r.n]));
});
