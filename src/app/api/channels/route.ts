import type { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { db } from "../../../db/client";
import { handle, requireUser } from "../../../server/http";

/** Наші акаунти, у яких є переписка, - для фільтра за каналом (запис 145) */
export const GET = handle(async (req: NextRequest) => {
  await requireUser(req);
  return db.execute(sql`select a.id, a.platform::text as platform, a.name from channel_accounts a
    where exists (select 1 from conversations c where c.channel_account_id = a.id and c.client_id is not null and c.last_message_at is not null) order by a.platform, a.name`);
});
