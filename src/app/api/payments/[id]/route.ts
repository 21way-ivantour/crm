import type { NextRequest } from "next/server";
import { db } from "../../../../db/client";
import { deletePayment } from "../../../../domain/bookings";
import { actorOf, handle, requireUser, type Ctx } from "../../../../server/http";

export const DELETE = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "payments", "delete");
  const id = (await ctx.params).id;
  await db.transaction((tx) => deletePayment(tx, actorOf(u, req), id));
  return { ok: true };
});
