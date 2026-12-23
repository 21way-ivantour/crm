import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../../db/client";
import { assertBookingAccess } from "../../../../domain/access";
import { BOOKING_STATUSES, updateBooking } from "../../../../domain/bookings";
import { actorOf, body, handle, requireUser, type Ctx } from "../../../../server/http";

const money = z.string().regex(/^\d+(\.\d{1,2})?$/, "Сума у форматі 1590 або 1590.50");
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const PATCH = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "bookings", "edit");
  const b = await body(req, z.object({
    status: z.enum(BOOKING_STATUSES).optional(), priceEur: money.nullish(), dueDate: day.nullish(),
    cancelReason: z.string().max(500).nullish(), retainedEur: money.nullish(), comment: z.string().max(2000).nullish(),
    departureId: z.string().uuid().optional(),
  }));
  const id = await assertBookingAccess(db, u, (await ctx.params).id);
  return db.transaction((tx) => updateBooking(tx, actorOf(u, req), id, b));
});
