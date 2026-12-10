import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../../../../db/client";
import { blockUser } from "../../../../../../domain/auth";
import { actorOf, body, handle, requireUser, type Ctx } from "../../../../../../server/http";

export const POST = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "users", "edit");
  const { id } = await ctx.params;
  const b = await body(req, z.object({ transferToUserId: z.string().uuid().optional() }));
  await db.transaction((tx) => blockUser(tx, actorOf(u, req), id, b.transferToUserId));
  return { ok: true };
});
