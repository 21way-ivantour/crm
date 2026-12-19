import type { NextRequest } from "next/server";
import { db } from "../../../../../../db/client";
import { unlockLogin } from "../../../../../../domain/auth";
import { actorOf, handle, requireUser, type Ctx } from "../../../../../../server/http";

/** Зняти блокування входу після 3 невдалих спроб, не чекаючи 30 хвилин */
export const POST = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "users", "edit");
  await unlockLogin(db, actorOf(u, req), (await ctx.params).id);
  return { ok: true };
});
