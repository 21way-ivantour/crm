import type { NextRequest } from "next/server";
import { asc } from "drizzle-orm";
import { db, schema } from "../../../db/client";
import { handle, requireUser } from "../../../server/http";

export const GET = handle(async (req: NextRequest) => {
  await requireUser(req);
  return db.select().from(schema.tags).orderBy(asc(schema.tags.group), asc(schema.tags.name));
});
