import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../../db/client";
import { saveStages, updatePipeline } from "../../../../domain/pipelinesAdmin";
import { forbidden } from "../../../../lib/errors";
import { canExtra } from "../../../../lib/permissions";
import { actorOf, body, handle, requireUser, type Ctx } from "../../../../server/http";

/** Назва воронки, архів і повний список етапів (назва, колір, тип, порядок) */
export const PATCH = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "deals", "view");
  if (!canExtra(u.permissions, "pipelines_setup")) throw forbidden();
  const b = await body(req, z.object({
    name: z.string().optional(), isActive: z.boolean().optional(),
    stages: z.array(z.object({
      id: z.string().uuid().nullish(), name: z.string(), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullish(), kind: z.enum(["open", "won", "lost"]),
    })).optional(),
  }));
  const id = (await ctx.params).id;
  return db.transaction(async (tx) => {
    const actor = actorOf(u, req);
    const p = await updatePipeline(tx, actor, id, { name: b.name, isActive: b.isActive });
    const stages = b.stages ? await saveStages(tx, actor, id, b.stages) : undefined;
    return { pipeline: p, stages };
  });
});
