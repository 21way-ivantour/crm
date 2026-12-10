import type { NextRequest } from "next/server";
import { db } from "../../../../db/client";
import { funnelSnapshot } from "../../../../domain/analytics";
import { handle, qp, requireUser } from "../../../../server/http";

export const GET = handle(async (req: NextRequest) => {
  await requireUser(req, "analytics", "view");
  return funnelSnapshot(db, qp(req, "pipeline") ?? "main");
});
