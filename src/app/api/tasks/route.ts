import type { NextRequest } from "next/server";
import { z } from "zod";
import { inArray } from "drizzle-orm";
import { db, schema } from "../../../db/client";
import { assertClientAccess, assertDealAccess } from "../../../domain/access";
import { createTask, listTasks } from "../../../domain/tasks";
import { actorOf, body, handle, qDate, qp, requireUser } from "../../../server/http";

export const GET = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "tasks", "view");
  const mine = u.permissions.scope === "own" || qp(req, "mine") === "1";
  const rows = await listTasks(db, {
    assigneeUserId: mine ? u.id : qp(req, "assignee"), status: (qp(req, "status") as "open" | undefined) ?? "open",
    overdue: qp(req, "overdue") === "1", clientId: qp(req, "clientId"), dealId: qp(req, "dealId"),
    dueFrom: qDate(req, "dueFrom"), dueTo: qDate(req, "dueTo"),
  });
  // Імʼя клієнта поруч із задачею - щоб у списку було видно, кому відповісти
  const ids = [...new Set(rows.map((t) => t.clientId).filter((x): x is string => !!x))];
  const names = ids.length ? await db.select({ id: schema.clients.id, displayName: schema.clients.displayName }).from(schema.clients).where(inArray(schema.clients.id, ids)) : [];
  return rows.map((t) => ({ ...t, clientName: names.find((n) => n.id === t.clientId)?.displayName ?? null }));
});

export const POST = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "tasks", "create");
  const b = await body(req, z.object({
    title: z.string().min(1), description: z.string().nullish(), dueAt: z.coerce.date().nullish(),
    assigneeUserId: z.string().uuid().nullish(), clientId: z.string().uuid().nullish(), dealId: z.string().uuid().nullish(),
  }));
  if (b.clientId) await assertClientAccess(db, u, b.clientId);
  if (b.dealId) await assertDealAccess(db, u, b.dealId);
  return createTask(db, actorOf(u, req), b);
});
