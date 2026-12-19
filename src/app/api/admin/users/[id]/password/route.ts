import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../../../../db/client";
import { setPasswordByAdmin } from "../../../../../../domain/auth";
import { actorOf, body, handle, requireUser, type Ctx } from "../../../../../../server/http";

/** Адміністратор задає пароль працівнику сам (запис 116) */
export const POST = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "users", "edit");
  const { id } = await ctx.params;
  const b = await body(req, z.object({ password: z.string().min(1), mustChange: z.boolean().default(false) }));
  await db.transaction((tx) => setPasswordByAdmin(tx, actorOf(u, req), id, b.password, b.mustChange));
  return { ok: true };
});
