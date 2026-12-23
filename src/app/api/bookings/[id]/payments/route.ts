import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../../../db/client";
import { assertBookingAccess } from "../../../../../domain/access";
import { addPayment, PAYMENT_TYPES } from "../../../../../domain/bookings";
import { actorOf, body, handle, requireUser, type Ctx } from "../../../../../server/http";

export const POST = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "payments", "create");
  const b = await body(req, z.object({
    paidAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), amountEur: z.string().regex(/^\d+(\.\d{1,2})?$/, "Сума у форматі 500 або 500.50"),
    type: z.enum(PAYMENT_TYPES), account: z.string().max(120).nullish(), comment: z.string().max(2000).nullish(),
  }));
  const id = await assertBookingAccess(db, u, (await ctx.params).id);
  return db.transaction((tx) => addPayment(tx, actorOf(u, req), id, b));
});
