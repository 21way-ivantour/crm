import type { NextRequest } from "next/server";
import { db } from "../../../../../db/client";
import { assertClientAccess } from "../../../../../domain/access";
import { clientGuides } from "../../../../../domain/guides";
import { handle, requireUser, type Ctx } from "../../../../../server/http";

/** Гайди клієнта: які надіслано і чи відкривав */
export const GET = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "clients", "view");
  return clientGuides(db, await assertClientAccess(db, u, (await ctx.params).id));
});
