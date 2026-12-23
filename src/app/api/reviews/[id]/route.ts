import type { NextRequest } from "next/server";
import { db } from "../../../../db/client";
import { assertClientAccess } from "../../../../domain/access";
import { deleteReview, reviewInfo } from "../../../../domain/reviews";
import { actorOf, handle, requireUser, uuid, type Ctx } from "../../../../server/http";

export const DELETE = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "clients", "edit");
  const id = uuid.parse((await ctx.params).id);
  await assertClientAccess(db, u, (await reviewInfo(db, id)).clientId);
  return deleteReview(db, actorOf(u, req), id);
});
