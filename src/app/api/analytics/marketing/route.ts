import type { NextRequest } from "next/server";
import { db } from "../../../../db/client";
import { marketingReport, M_GROUPS, spendTimeline, type MGroup } from "../../../../domain/marketing";
import { handle, qDate, qp, requireUser } from "../../../../server/http";

/** Маркетинг і юніт-економіка (записи 77-78): ?group=direction|audience|campaign|adset|ad|source&direction=<id|none>&timeline=1 */
export const GET = handle(async (req: NextRequest) => {
  await requireUser(req, "analytics", "view");
  const to = qDate(req, "to") ?? new Date();
  const from = qDate(req, "from") ?? new Date(to.getTime() - 30 * 86400_000);
  const g = qp(req, "group") ?? "direction";
  const group = ((M_GROUPS as string[]).includes(g) ? g : "direction") as MGroup;
  const direction = qp(req, "direction");
  const dir = direction === "none" || (direction && /^[0-9a-f-]{36}$/i.test(direction)) ? direction : null;
  const [report, timeline] = await Promise.all([
    marketingReport(db, from, to, group, dir),
    qp(req, "timeline") ? spendTimeline(db, from, to, dir) : Promise.resolve(null),
  ]);
  return { ...report, group, timeline };
});
