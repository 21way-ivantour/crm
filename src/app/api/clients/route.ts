import type { NextRequest } from "next/server";
import { z } from "zod";
import { and, desc, isNull } from "drizzle-orm";
import { db, schema } from "../../../db/client";
import { clientScope } from "../../../domain/access";
import { createClient, searchClients } from "../../../domain/clients";
import { clientFilterConds, parseFilter } from "../../../domain/filters";
import { clientTrips } from "../../../domain/clientTrips";
import { kyivDay } from "../../../lib/kyiv";
import { canSee, maskClient } from "../../../lib/permissions";
import { actorOf, body, handle, qp, requireUser } from "../../../server/http";

/** ?q= - швидкий пошук (у тому числі контакти «Поза воронкою»); ?f=<json> - фільтри списку клієнтів */
export const GET = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "clients", "view");
  const limit = Math.min(Number(qp(req, "limit") ?? 30), 1000);
  const raw = qp(req, "f");
  const scope = await clientScope(db, u);
  if (raw !== undefined) {
    const f = parseFilter(raw);
    const conds = [isNull(schema.clients.deletedAt), isNull(schema.clients.mergedIntoId), ...clientFilterConds(f, { customersDefault: qp(req, "scope") !== "cluster" })];
    if (scope) conds.push(scope);
    const rows = await db.select().from(schema.clients).where(and(...conds)).orderBy(desc(schema.clients.lastActivityAt)).limit(limit);
    const trips = await clientTrips(db, rows.map((c) => c.id), { money: canSee(u.permissions, "payments"), today: kyivDay(new Date()) });
    return rows.map((c) => ({ ...maskClient(u.permissions, c), ...trips.get(c.id) }));
  }
  const rows = await searchClients(db, qp(req, "q") ?? "", limit, scope);
  return rows.map((c) => maskClient(u.permissions, c));
});

export const POST = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "clients", "create");
  const b = await body(req, z.object({
    displayName: z.string().min(1), firstName: z.string().nullish(), lastName: z.string().nullish(),
    phone: z.string().nullish(), email: z.string().nullish(), responsibleUserId: z.string().uuid().nullish(),
  }));
  return db.transaction((tx) => createClient(tx, actorOf(u, req), { ...b, responsibleUserId: b.responsibleUserId ?? u.id }));
});
