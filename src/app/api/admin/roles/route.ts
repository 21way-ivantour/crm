import type { NextRequest } from "next/server";
import { asc } from "drizzle-orm";
import { db, schema } from "../../../../db/client";
import { ACTIONS, SECTIONS, SENSITIVE } from "../../../../lib/permissions";
import { handle, requireUser } from "../../../../server/http";

/** Ролі і довідник прав для екрана «Картка користувача» (галочки) */
export const GET = handle(async (req: NextRequest) => {
  await requireUser(req, "users", "view");
  const roles = await db.select().from(schema.roles).orderBy(asc(schema.roles.name));
  return { roles, sections: SECTIONS, actions: ACTIONS, sensitive: SENSITIVE };
});
