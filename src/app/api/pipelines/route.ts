import type { NextRequest } from "next/server";
import { db } from "../../../db/client";
import { getPipelinesWithStages } from "../../../domain/deals";
import { canUsePipeline } from "../../../lib/permissions";
import { handle, requireUser } from "../../../server/http";

export const GET = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "deals", "view");
  return (await getPipelinesWithStages(db)).filter((p) => canUsePipeline(u.permissions, p.code));
});
