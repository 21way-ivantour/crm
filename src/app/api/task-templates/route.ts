import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../db/client";
import { listTaskTemplates, saveTaskTemplates } from "../../../domain/tasks";
import { forbidden } from "../../../lib/errors";
import { canExtra } from "../../../lib/permissions";
import { actorOf, body, handle, requireUser } from "../../../server/http";

export const GET = handle(async (req: NextRequest) => {
  await requireUser(req, "tasks", "view");
  return listTaskTemplates(db);
});

/** Зберегти список шаблонів (адміністратор або право «Шаблони задач») */
export const PUT = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "tasks", "view");
  if (!canExtra(u.permissions, "task_templates")) throw forbidden();
  const b = await body(req, z.object({ items: z.array(z.object({ id: z.string().uuid().nullish(), title: z.string(), dueInMinutes: z.number().int().min(0).nullable() })) }));
  return db.transaction((tx) => saveTaskTemplates(tx, actorOf(u, req), b.items));
});
