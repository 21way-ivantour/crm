import type { NextRequest } from "next/server";
import { db } from "../../../../../db/client";
import { resolveClientId } from "../../../../../domain/clients";
import { clientGuides } from "../../../../../domain/guides";
import { handle, requireUser, type Ctx } from "../../../../../server/http";

/** Гайди клієнта: які надіслано і чи відкривав */
export const GET = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  await requireUser(req, "clients", "view");
  return clientGuides(db, await resolveClientId(db, (await ctx.params).id));
});
