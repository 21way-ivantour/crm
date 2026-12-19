import type { NextRequest } from "next/server";
import { z } from "zod";
import { and, desc, eq, isNull } from "drizzle-orm";
import { db, schema } from "../../../db/client";
import { createClient, searchClients } from "../../../domain/clients";
import { clientFilterConds, parseFilter } from "../../../domain/filters";
import { maskClient } from "../../../lib/permissions";
import { actorOf, body, handle, qp, requireUser } from "../../../server/http";

/** ?q= - швидкий пошук (у тому числі контакти «Поза воронкою»); ?f=<json> - фільтри списку клієнтів */
export const GET = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "clients", "view");
  const limit = Math.min(Number(qp(req, "limit") ?? 30), 1000);
  const raw = qp(req, "f");
  if (raw !== undefined) {
    const f = parseFilter(raw);
    const conds = [isNull(schema.clients.deletedAt), isNull(schema.clients.mergedIntoId), ...clientFilterConds(f, { customersDefault: qp(req, "scope") !== "cluster" })];
    if (u.permissions.scope === "own") conds.push(eq(schema.clients.responsibleUserId, u.id));
    const rows = await db.select().from(schema.clients).where(and(...conds)).orderBy(desc(schema.clients.lastActivityAt)).limit(limit);
    return rows.map((c) => maskClient(u.permissions, c));
  }
  const rows = await searchClients(db, qp(req, "q") ?? "", limit, u.permissions.scope === "own" ? u.id : undefined);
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
