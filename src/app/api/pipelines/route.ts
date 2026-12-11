import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../db/client";
import { getPipelinesWithStages } from "../../../domain/deals";
import { createPipeline } from "../../../domain/pipelinesAdmin";
import { forbidden } from "../../../lib/errors";
import { canExtra, canUsePipeline } from "../../../lib/permissions";
import { actorOf, body, handle, qp, requireUser } from "../../../server/http";

export const GET = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "deals", "view");
  const all = qp(req, "all") === "1" && canExtra(u.permissions, "pipelines_setup");
  return (await getPipelinesWithStages(db, { includeArchived: all })).filter((p) => canUsePipeline(u.permissions, p.code));
});

/** Нова воронка (право «Налаштування воронок») */
export const POST = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "deals", "view");
  if (!canExtra(u.permissions, "pipelines_setup")) throw forbidden();
  const b = await body(req, z.object({ name: z.string().trim().min(1, "Вкажіть назву воронки"), copyFromCode: z.string().nullish() }));
  return db.transaction((tx) => createPipeline(tx, actorOf(u, req), b));
});
