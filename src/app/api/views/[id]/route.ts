import type { NextRequest } from "next/server";
import { db } from "../../../../db/client";
import { deleteView } from "../../../../domain/views";
import { handle, requireUser, type Ctx } from "../../../../server/http";

export const DELETE = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req);
  await deleteView(db, { id: u.id, isAdmin: u.roleCode === "admin" }, (await ctx.params).id);
  return { ok: true };
});
