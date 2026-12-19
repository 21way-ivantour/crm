import type { NextRequest } from "next/server";
import { db } from "../../../../../db/client";
import { M_GROUPS, periodReach, type MGroup } from "../../../../../domain/marketing";
import { handle, qDate, qp, requireUser } from "../../../../../server/http";

/** Унікальне охоплення і частота за період з кабінету (запис 111): ?group=&from=&to=&keys=k1|k2 - окремо від звіту, щоб сторінка не чекала */
export const GET = handle(async (req: NextRequest) => {
  await requireUser(req, "analytics", "view");
  const to = qDate(req, "to") ?? new Date();
  const from = qDate(req, "from") ?? new Date(to.getTime() - 30 * 86400_000);
  const g = qp(req, "group") ?? "direction";
  const group = ((M_GROUPS as string[]).includes(g) ? g : "direction") as MGroup;
  const keys = (qp(req, "keys") ?? "").split("|").map((s) => s.trim()).filter(Boolean);
  return { reach: await periodReach(db, from, to, group, keys) };
});
