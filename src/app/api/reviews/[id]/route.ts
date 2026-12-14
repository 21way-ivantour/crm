import type { NextRequest } from "next/server";
import { db } from "../../../../db/client";
import { deleteReview } from "../../../../domain/reviews";
import { actorOf, handle, requireUser, uuid, type Ctx } from "../../../../server/http";

export const DELETE = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "clients", "edit");
  return deleteReview(db, actorOf(u, req), uuid.parse((await ctx.params).id));
});
