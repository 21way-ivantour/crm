import type { NextRequest } from "next/server";
import { db } from "../../../../../db/client";
import { assertClientAccess } from "../../../../../domain/access";
import { clientBookings } from "../../../../../domain/bookings";
import { handle, requireUser, type Ctx } from "../../../../../server/http";

/** Броні й оплати клієнта (запис 53) */
export const GET = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "bookings", "view");
  return clientBookings(db, await assertClientAccess(db, u, (await ctx.params).id));
});
