import type { NextRequest } from "next/server";
import { db } from "../../../../../db/client";
import { assertClientAccess } from "../../../../../domain/access";
import { clientAcquisition } from "../../../../../domain/marketing";
import { handle, requireUser, type Ctx } from "../../../../../server/http";

/** Історія залучення клієнта: рекламні дотики з вартістю, повторне залучення, CAC броней (запис 78) */
export const GET = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "analytics", "view");
  return clientAcquisition(db, await assertClientAccess(db, u, (await ctx.params).id));
});
