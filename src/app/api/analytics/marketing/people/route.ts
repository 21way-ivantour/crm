import type { NextRequest } from "next/server";
import { db } from "../../../../../db/client";
import { clientScope } from "../../../../../domain/access";
import { adPeople } from "../../../../../domain/adPeople";
import { M_GROUPS, type MGroup } from "../../../../../domain/marketing";
import { AppError } from "../../../../../lib/errors";
import { can } from "../../../../../lib/permissions";
import { handle, qDate, qp, requireUser } from "../../../../../server/http";

/** Люди за рядком «Маркетингу» (запис 151): ?group=campaign|adset|ad|audience|source&key=…&from&to&direction; без key - «Не визначено» */
export const GET = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "analytics", "view");
  if (!can(u.permissions, "clients", "view")) throw new AppError("forbidden", "Немає доступу до клієнтів", 403);
  const group = qp(req, "group") as MGroup;
  if (!M_GROUPS.includes(group)) throw new AppError("bad_group", "Невідомий розріз");
  const to = qDate(req, "to") ?? new Date();
  const from = qDate(req, "from") ?? new Date(to.getTime() - 30 * 86400_000);
  const direction = qp(req, "direction");
  return adPeople(db, { from, to, group, key: qp(req, "key") ?? null, scope: await clientScope(db, u),
    direction: direction === "none" || (direction && /^[0-9a-f-]{36}$/i.test(direction)) ? direction : null });
});
