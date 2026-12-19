import type { NextRequest } from "next/server";
import { asc, eq, sql } from "drizzle-orm";
import { db, schema } from "../../../db/client";
import { handle, requireUser } from "../../../server/http";

/** Короткий список активних співробітників (для вибору відповідального) */
export const GET = handle(async (req: NextRequest) => {
  await requireUser(req);
  return db.select({ id: schema.users.id, fullName: schema.users.fullName, hasAvatar: sql<boolean>`${schema.users.avatarKey} is not null` }).from(schema.users)
    .where(eq(schema.users.isActive, true)).orderBy(asc(schema.users.fullName));
});
