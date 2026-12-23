import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../../../db/client";
import { assertDealAccess } from "../../../../../domain/access";
import { moveDealToPipeline } from "../../../../../domain/deals";
import { actorOf, body, handle, requireUser, type Ctx } from "../../../../../server/http";

/** «Перенести в іншу воронку»: stageId - етап цільової воронки; expectedStageId - захист від одночасних змін */
export const POST = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "deals", "edit");
  const b = await body(req, z.object({ stageId: z.string().uuid(), expectedStageId: z.string().uuid().optional() }));
  const id = await assertDealAccess(db, u, (await ctx.params).id);
  return db.transaction((tx) => moveDealToPipeline(tx, actorOf(u, req), id, b.stageId, { expectedStageId: b.expectedStageId, reason: "manual_pipeline" }));
});
