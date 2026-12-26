import type { NextRequest } from "next/server";
import { asc, eq, sql } from "drizzle-orm";
import { db, schema } from "../../../db/client";
import { departureMoney } from "../../../domain/bookings";
import { departureGaps } from "../../../domain/members";
import { kyivDay } from "../../../lib/kyiv";
import { departureStatus } from "../../../lib/zones";
import { handle, requireUser } from "../../../server/http";

export const GET = handle(async (req: NextRequest) => {
  await requireUser(req, "departures", "view");
  // Заявки по виїзду: відкриті угоди і успішні 
  // «Цікавляться» - відкриті угоди продажів по виїзду (без угод «Продукт», вони вже в бронях)
  const openDeals = sql<number>`(select count(*)::int from deals d join pipelines p on p.id = d.pipeline_id where d.departure_id = ${schema.departures.id} and d.status = 'open' and d.deleted_at is null and p.code <> 'product')`;
  const wonDeals = sql<number>`(select count(*)::int from deals d where d.departure_id = ${schema.departures.id} and d.status = 'won' and d.deleted_at is null)`;
  const rows = await db.select({ departure: schema.departures, direction: schema.directions.name, openDeals, wonDeals }).from(schema.departures)
    .leftJoin(schema.directions, eq(schema.directions.id, schema.departures.directionId)).orderBy(asc(schema.departures.startDate));
  // Броні й оплати по виїзду (записи 53-54): продано місць, сплачено, очікується
  const money = new Map((await departureMoney(db)).map((m) => [m.id, m]));
  const anyBookings = money.size > 0;
  const today = kyivDay(new Date());
  const gaps = await departureGaps(db, today);
  return rows.map((r) => { const m = money.get(r.departure.id); return { ...r, departure: { ...r.departure, status: departureStatus(r.departure, m?.booked ?? 0, today) }, booked: m?.booked ?? 0, fromBookings: anyBookings, paidEur: m?.paid ?? "0", expectedEur: m?.expected ?? "0", gaps: gaps.get(r.departure.id) ?? null }; });
});
