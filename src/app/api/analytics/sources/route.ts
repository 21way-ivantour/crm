import type { NextRequest } from "next/server";
import { db } from "../../../../db/client";
import { GROUP_BY, sourcesReport, type GroupBy } from "../../../../domain/analytics";
import { parseFilter } from "../../../../domain/filters";
import { handle, qDate, qp, requireUser } from "../../../../server/http";

export const GET = handle(async (req: NextRequest) => {
  await requireUser(req, "analytics", "view");
  const to = qDate(req, "to") ?? new Date();
  const from = qDate(req, "from") ?? new Date(to.getTime() - 30 * 86400_000);
  const g = qp(req, "groupBy") ?? "inquiry_type";
  return sourcesReport(db, from, to, ((GROUP_BY as string[]).includes(g) ? g : "inquiry_type") as GroupBy, parseFilter(qp(req, "f")));
});
