import type { NextRequest } from "next/server";
import { db } from "../../../../../../db/client";
import { listSessions, revokeAllSessions } from "../../../../../../domain/auth";
import { actorOf, handle, requireUser, type Ctx } from "../../../../../../server/http";

export const GET = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  await requireUser(req, "users", "view");
  return listSessions((await ctx.params).id);
});

export const DELETE = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "users", "edit");
  await revokeAllSessions(db, actorOf(u, req), (await ctx.params).id);
  return { ok: true };
});
