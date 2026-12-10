import type { NextRequest } from "next/server";
import { asc } from "drizzle-orm";
import { db, schema } from "../../../db/client";
import { canUseChannel } from "../../../lib/permissions";
import { handle, requireUser } from "../../../server/http";

export const GET = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "chats", "view");
  const rows = await db.select().from(schema.channelAccounts).orderBy(asc(schema.channelAccounts.name));
  return rows.filter((r) => canUseChannel(u.permissions, r.id));
});
