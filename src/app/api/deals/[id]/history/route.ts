import type { NextRequest } from "next/server";
import { db } from "../../../../../db/client";
import { dealHistory } from "../../../../../domain/deals";
import { handle, requireUser, type Ctx } from "../../../../../server/http";

export const GET = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  await requireUser(req, "deals", "view");
  return dealHistory(db, (await ctx.params).id);
});
