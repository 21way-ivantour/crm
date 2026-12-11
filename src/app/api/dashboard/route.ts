import type { NextRequest } from "next/server";
import { db } from "../../../db/client";
import { dashboard } from "../../../domain/dashboard";
import { handle, qDate, qp, requireUser } from "../../../server/http";

export const GET = handle(async (req: NextRequest) => {
  await requireUser(req, "analytics", "view");
  const to = qDate(req, "to") ?? new Date();
  const from = qDate(req, "from") ?? new Date(to.getTime() - 30 * 86400_000);
  return dashboard(db, { from, to, pipelineCode: qp(req, "pipeline") ?? "main", directionId: qp(req, "direction") ?? null });
});
