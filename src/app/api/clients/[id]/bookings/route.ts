import type { NextRequest } from "next/server";
import { db } from "../../../../../db/client";
import { clientBookings } from "../../../../../domain/bookings";
import { handle, requireUser, type Ctx } from "../../../../../server/http";

/** Броні й оплати клієнта (запис 53) */
export const GET = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  await requireUser(req, "bookings", "view");
  return clientBookings(db, (await ctx.params).id);
});
