import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../../../db/client";
import { assertClientAccess } from "../../../../../domain/access";
import { setExcluded } from "../../../../../domain/workspace";
import { forbidden } from "../../../../../lib/errors";
import { canExtra } from "../../../../../lib/permissions";
import { actorOf, body, handle, requireUser, type Ctx } from "../../../../../server/http";

/** «Поза воронкою»: окреме право, ставиться на клієнта (усі його канали) */
export const POST = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "clients", "view");
  if (!canExtra(u.permissions, "exclude_contacts")) throw forbidden();
  const b = await body(req, z.object({ on: z.boolean(), reason: z.string().nullish() }));
  const id = await assertClientAccess(db, u, (await ctx.params).id);
  return db.transaction((tx) => setExcluded(tx, actorOf(u, req), id, b.on, b.reason));
});
