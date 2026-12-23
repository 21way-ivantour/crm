import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../db/client";
import { assertClientAccess, assertFullScope } from "../../../domain/access";
import { listDuplicateSuggestions, resolveDuplicate } from "../../../domain/clients";
import { AppError } from "../../../lib/errors";
import { actorOf, body, handle, qp, requireUser } from "../../../server/http";

export const GET = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "clients", "edit");
  const clientId = qp(req, "clientId");
  if (clientId) await assertClientAccess(db, u, clientId); else assertFullScope(u);
  const limit = Math.min(2000, Math.max(1, Number(qp(req, "limit") ?? 100) || 100));
  return listDuplicateSuggestions(db, limit, clientId);
});

/** Масова обробка підказок дублів (запис 106): кожна пара - окремо, помилка однієї не зупиняє інші */
export const POST = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "clients", "edit");
  const b = await body(req, z.object({ action: z.enum(["merge", "dismiss"]), ids: z.array(z.string().uuid()).min(1).max(2000) }));
  assertFullScope(u);
  const actor = actorOf(u, req);
  let done = 0;
  const failed: { id: string; message: string }[] = [];
  for (const id of b.ids) {
    try {
      const r = await db.transaction((tx) => resolveDuplicate(tx, actor, id, b.action));
      if (r !== "skipped") done++;
    } catch (e) {
      failed.push({ id, message: e instanceof AppError ? e.message : "Не вдалося обробити пару" });
    }
  }
  return { done, failed };
});
