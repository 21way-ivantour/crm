import type { NextRequest } from "next/server";
import { db } from "../../../../../db/client";
import { assertClientAccess } from "../../../../../domain/access";
import { chatMatches } from "../../../../../domain/bookingMatch";
import { canChat } from "../../../../../lib/permissions";
import { handle, requireUser, type Ctx } from "../../../../../server/http";

/** Картка без переписки (запис 151): чиї чати схожі на цю людину */
export const GET = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "clients", "edit");
  const id = await assertClientAccess(db, u, (await ctx.params).id);
  const out = [];
  for (const m of await chatMatches(db, id)) {
    if (await assertClientAccess(db, u, m.clientId).then(() => true, () => false)) out.push(canChat(u.permissions, "view") ? m : { ...m, lastText: null });
  }
  return out;
});
