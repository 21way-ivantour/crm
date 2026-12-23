import type { NextRequest } from "next/server";
import { z } from "zod";
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "../../../db/client";
import { clientScope } from "../../../domain/access";
import { audit } from "../../../domain/audit";
import { clientFilterConds, filterSchema } from "../../../domain/filters";
import { actorOf, body, handle, requireUser } from "../../../server/http";

/** Кластери клієнтів = збережені набори фільтрів, спільні для команди (запис 14) */
export const GET = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "clients", "view");
  const scope = await clientScope(db, u);
  const rows = await db.select().from(schema.savedViews).where(eq(schema.savedViews.entity, "cluster")).orderBy(schema.savedViews.name);
  const out = [];
  for (const v of rows) {
    const f = filterSchema.safeParse(v.filters);
    const conds = [sql`${schema.clients.deletedAt} is null`, sql`${schema.clients.mergedIntoId} is null`, ...clientFilterConds(f.success ? f.data : {}, { customersDefault: false })];
    if (scope) conds.push(scope);
    const n = await db.select({ n: sql<number>`count(*)::int` }).from(schema.clients).where(and(...conds));
    out.push({ ...v, count: n[0]?.n ?? 0 });
  }
  return out;
});

export const POST = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "clients", "edit");
  const b = await body(req, z.object({ name: z.string().trim().min(1, "Вкажіть назву кластера"), filters: filterSchema }));
  const [v] = await db.insert(schema.savedViews).values({ ownerUserId: null, roleId: null, entity: "cluster", name: b.name, filters: b.filters }).returning();
  await audit(db, actorOf(u, req), "cluster.create", "cluster", v!.id, { name: b.name });
  return v;
});
