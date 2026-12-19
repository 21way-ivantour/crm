import type { NextRequest } from "next/server";
import { desc, eq, isNotNull } from "drizzle-orm";
import { db, schema } from "../../../../db/client";
import { handle, requireUser } from "../../../../server/http";

/** Розбіжності CRM і таблиці бронювань після останнього імпорту (запис 110): що саме не сходиться і де */
export const GET = handle(async (req: NextRequest) => {
  await requireUser(req, "bookings", "view");
  return db.select({
    id: schema.bookings.id, mismatch: schema.bookings.mismatch, contractNo: schema.bookings.contractNo, dealId: schema.bookings.dealId,
    clientId: schema.clients.id, clientName: schema.clients.displayName, departureTitle: schema.departures.title,
  }).from(schema.bookings)
    .innerJoin(schema.clients, eq(schema.clients.id, schema.bookings.clientId))
    .leftJoin(schema.departures, eq(schema.departures.id, schema.bookings.departureId))
    .where(isNotNull(schema.bookings.mismatch)).orderBy(desc(schema.bookings.updatedAt)).limit(500);
});
