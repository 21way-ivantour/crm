import type { NextRequest } from "next/server";
import { and, desc, eq, isNotNull } from "drizzle-orm";
import { db, schema } from "../../../../db/client";
import { clientScope } from "../../../../domain/access";
import { handle, requireUser } from "../../../../server/http";

/** Розбіжності CRM і таблиці бронювань після останнього імпорту (запис 110): що саме не сходиться і де */
export const GET = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "bookings", "view");
  return db.select({
    id: schema.bookings.id, mismatch: schema.bookings.mismatch, contractNo: schema.bookings.contractNo, dealId: schema.bookings.dealId,
    clientId: schema.clients.id, clientName: schema.clients.displayName, departureTitle: schema.departures.title,
  }).from(schema.bookings)
    .innerJoin(schema.clients, eq(schema.clients.id, schema.bookings.clientId))
    .leftJoin(schema.departures, eq(schema.departures.id, schema.bookings.departureId))
    .where(and(isNotNull(schema.bookings.mismatch), (await clientScope(db, u)) ?? undefined)).orderBy(desc(schema.bookings.updatedAt)).limit(500);
});
