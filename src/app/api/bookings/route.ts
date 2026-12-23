import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../db/client";
import { assertClientAccess, assertDealAccess } from "../../../domain/access";
import { createBooking } from "../../../domain/bookings";
import { actorOf, body, handle, requireUser } from "../../../server/http";

const money = z.string().regex(/^\d+(\.\d{1,2})?$/, "Сума у форматі 1590 або 1590.50");

export const POST = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "bookings", "create");
  const b = await body(req, z.object({
    clientId: z.string().uuid(), dealId: z.string().uuid().nullish(), departureId: z.string().uuid(),
    priceEur: money.nullish(), contractNo: z.string().max(40).nullish(), comment: z.string().max(2000).nullish(),
  }));
  await assertClientAccess(db, u, b.clientId);
  if (b.dealId) await assertDealAccess(db, u, b.dealId);
  return db.transaction((tx) => createBooking(tx, actorOf(u, req), b));
});
