import type { NextRequest } from "next/server";
import { asc, eq } from "drizzle-orm";
import { db, schema } from "../../../db/client";
import { handle, requireUser } from "../../../server/http";

export const GET = handle(async (req: NextRequest) => {
  await requireUser(req);
  return db.select({ id: schema.directions.id, name: schema.directions.name }).from(schema.directions)
    .where(eq(schema.directions.isActive, true)).orderBy(asc(schema.directions.name));
});
