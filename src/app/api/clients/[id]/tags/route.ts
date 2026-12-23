import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../../../db/client";
import { assertClientAccess } from "../../../../../domain/access";
import { setClientTag } from "../../../../../domain/clients";
import { actorOf, body, handle, requireUser, type Ctx } from "../../../../../server/http";

export const POST = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "clients", "edit");
  const b = await body(req, z.object({ tag: z.string(), on: z.boolean() }));
  await setClientTag(db, actorOf(u, req), await assertClientAccess(db, u, (await ctx.params).id), b.tag, b.on);
  return { ok: true };
});
