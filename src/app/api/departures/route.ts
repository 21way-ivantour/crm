import type { NextRequest } from "next/server";
import { asc, eq, sql } from "drizzle-orm";
import { db, schema } from "../../../db/client";
import { handle, requireUser } from "../../../server/http";

export const GET = handle(async (req: NextRequest) => {
  await requireUser(req, "departures", "view");
  // Заявки по виїзду: відкриті угоди і успішні (броні зʼявляться з модулем бронювань)
  const openDeals = sql<number>`(select count(*)::int from deals d where d.departure_id = ${schema.departures.id} and d.status = 'open' and d.deleted_at is null)`;
  const wonDeals = sql<number>`(select count(*)::int from deals d where d.departure_id = ${schema.departures.id} and d.status = 'won' and d.deleted_at is null)`;
  return db.select({ departure: schema.departures, direction: schema.directions.name, openDeals, wonDeals }).from(schema.departures)
    .leftJoin(schema.directions, eq(schema.directions.id, schema.departures.directionId)).orderBy(asc(schema.departures.startDate));
});
