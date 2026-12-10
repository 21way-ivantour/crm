import type { NextRequest } from "next/server";
import { asc, eq } from "drizzle-orm";
import { db, schema } from "../../../db/client";
import { handle, requireUser } from "../../../server/http";

/** Короткий список активних співробітників (для вибору відповідального) */
export const GET = handle(async (req: NextRequest) => {
  await requireUser(req);
  return db.select({ id: schema.users.id, fullName: schema.users.fullName }).from(schema.users)
    .where(eq(schema.users.isActive, true)).orderBy(asc(schema.users.fullName));
});
