import type { NextRequest } from "next/server";
import { db } from "../../../../../db/client";
import { undoMerge } from "../../../../../domain/clients";
import { actorOf, handle, requireUser, type Ctx } from "../../../../../server/http";

export const POST = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "clients", "edit");
  const id = (await ctx.params).id;
  await db.transaction((tx) => undoMerge(tx, actorOf(u, req), id));
  return { ok: true };
});
