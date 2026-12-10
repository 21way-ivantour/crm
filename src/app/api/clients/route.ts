import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../db/client";
import { createClient, searchClients } from "../../../domain/clients";
import { maskClient } from "../../../lib/permissions";
import { actorOf, body, handle, qp, requireUser } from "../../../server/http";

export const GET = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "clients", "view");
  const rows = await searchClients(db, qp(req, "q") ?? "", Number(qp(req, "limit") ?? 30), u.permissions.scope === "own" ? u.id : undefined);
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
