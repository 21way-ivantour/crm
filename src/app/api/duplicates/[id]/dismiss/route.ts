import type { NextRequest } from "next/server";
import { db } from "../../../../../db/client";
import { dismissDuplicate } from "../../../../../domain/clients";
import { actorOf, handle, requireUser, type Ctx } from "../../../../../server/http";

export const POST = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "clients", "edit");
  await dismissDuplicate(db, actorOf(u, req), (await ctx.params).id);
  return { ok: true };
});
