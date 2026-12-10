import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../db/client";
import { createTask, listTasks } from "../../../domain/tasks";
import { actorOf, body, handle, qp, requireUser } from "../../../server/http";

export const GET = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "tasks", "view");
  const mine = u.permissions.scope === "own" || qp(req, "mine") === "1";
  return listTasks(db, {
    assigneeUserId: mine ? u.id : qp(req, "assignee"), status: (qp(req, "status") as "open" | undefined) ?? "open",
    overdue: qp(req, "overdue") === "1", clientId: qp(req, "clientId"), dealId: qp(req, "dealId"),
  });
});

export const POST = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "tasks", "create");
  const b = await body(req, z.object({
    title: z.string().min(1), description: z.string().nullish(), dueAt: z.coerce.date().nullish(),
    assigneeUserId: z.string().uuid().nullish(), clientId: z.string().uuid().nullish(), dealId: z.string().uuid().nullish(),
  }));
  return createTask(db, actorOf(u, req), b);
});
