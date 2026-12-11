import type { NextRequest } from "next/server";
import { db } from "../../../../../db/client";
import { restoreDeal } from "../../../../../domain/deals";
import { actorOf, handle, requireUser, type Ctx } from "../../../../../server/http";

/** Відновити видалену угоду - лише адміністратор */
export const POST = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "users", "edit");
  const id = (await ctx.params).id;
  await db.transaction((tx) => restoreDeal(tx, actorOf(u, req), id));
  return { ok: true };
});
