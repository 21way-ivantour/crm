import type { NextRequest } from "next/server";
import { asc, eq } from "drizzle-orm";
import { db, schema } from "../../../db/client";
import { handle, requireUser } from "../../../server/http";

export const GET = handle(async (req: NextRequest) => {
  await requireUser(req, "departures", "view");
  return db.select({ departure: schema.departures, direction: schema.directions.name }).from(schema.departures)
    .leftJoin(schema.directions, eq(schema.directions.id, schema.departures.directionId)).orderBy(asc(schema.departures.startDate));
});
