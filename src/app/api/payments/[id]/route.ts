import type { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db, schema } from "../../../../db/client";
import { assertBookingAccess } from "../../../../domain/access";
import { deletePayment } from "../../../../domain/bookings";
import { notFound } from "../../../../lib/errors";
import { actorOf, handle, requireUser, uuid, type Ctx } from "../../../../server/http";

export const DELETE = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "payments", "delete");
  const id = uuid.parse((await ctx.params).id);
  const p = await db.query.payments.findFirst({ where: eq(schema.payments.id, id), columns: { bookingId: true } });
  if (!p) throw notFound("Оплату");
  await assertBookingAccess(db, u, p.bookingId);
  await db.transaction((tx) => deletePayment(tx, actorOf(u, req), id));
  return { ok: true };
});
