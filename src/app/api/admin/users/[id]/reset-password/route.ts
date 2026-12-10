import type { NextRequest } from "next/server";
import { db } from "../../../../../../db/client";
import { resetPassword } from "../../../../../../domain/auth";
import { actorOf, handle, requireUser, type Ctx } from "../../../../../../server/http";

export const POST = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "users", "edit");
  const { id } = await ctx.params;
  return { temporaryPassword: await db.transaction((tx) => resetPassword(tx, actorOf(u, req), id)) };
});
