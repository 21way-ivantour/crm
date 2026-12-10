import { afterAll, beforeEach } from "vitest";
import { sql } from "drizzle-orm";
import { db, sqlClient } from "../src/db/client";
import { seedReference } from "../src/domain/seed";

beforeEach(async () => {
  const rows = await db.execute(sql`select tablename from pg_tables where schemaname = 'public' and tablename not like '__drizzle%'`);
  const names = (rows as unknown as { tablename: string }[]).map((r) => `"${r.tablename}"`).join(", ");
  await db.execute(sql.raw(`truncate ${names} restart identity cascade`));
  await seedReference(db);
});

afterAll(async () => { await sqlClient.end(); });
