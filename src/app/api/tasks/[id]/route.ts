import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../../db/client";
import { assertTaskAccess } from "../../../../domain/access";
import { updateTask } from "../../../../domain/tasks";
import { actorOf, body, handle, requireUser, type Ctx } from "../../../../server/http";

export const PATCH = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "tasks", "edit");
  const b = await body(req, z.object({
    title: z.string().min(1).optional(), description: z.string().nullish(), dueAt: z.coerce.date().nullish(),
    assigneeUserId: z.string().uuid().nullish(), status: z.enum(["open", "done", "cancelled"]).optional(),
  }));
  return updateTask(db, actorOf(u, req), await assertTaskAccess(db, u, (await ctx.params).id), b);
});
