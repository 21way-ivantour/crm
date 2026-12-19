import type { NextRequest } from "next/server";
import { listLogins } from "../../../../../../domain/auth";
import { handle, requireUser, type Ctx } from "../../../../../../server/http";

/** Журнал входів працівника (запис 116): останні 200 спроб */
export const GET = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  await requireUser(req, "users", "view");
  return listLogins((await ctx.params).id);
});
