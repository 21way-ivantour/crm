import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../../../db/client";
import { assertClientAccess } from "../../../../../domain/access";
import { setStar } from "../../../../../domain/stars";
import { body, handle, requireUser, type Ctx } from "../../../../../server/http";

/** Поставити або зняти свою зірочку на людині (запис 147) */
export const PUT = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "clients", "view");
  const { on } = await body(req, z.object({ on: z.boolean() }));
  return setStar(db, u.id, await assertClientAccess(db, u, (await ctx.params).id), on);
});
