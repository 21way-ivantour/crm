import type { NextRequest } from "next/server";
import { db } from "../../../../db/client";
import { sourcesReport, type GroupBy } from "../../../../domain/analytics";
import { handle, qDate, qp, requireUser } from "../../../../server/http";

const GROUPS = new Set(["inquiry_type", "audience", "campaign", "adset", "ad", "direction", "geo", "utm_source", "utm_campaign"]);

export const GET = handle(async (req: NextRequest) => {
  await requireUser(req, "analytics", "view");
  const to = qDate(req, "to") ?? new Date();
  const from = qDate(req, "from") ?? new Date(to.getTime() - 30 * 86400_000);
  const g = qp(req, "groupBy") ?? "inquiry_type";
  return sourcesReport(db, from, to, (GROUPS.has(g) ? g : "inquiry_type") as GroupBy);
});
