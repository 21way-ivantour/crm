import type { NextRequest } from "next/server";
import { db } from "../../../db/client";
import { todayData, type TodayKey } from "../../../domain/today";
import { can } from "../../../lib/permissions";
import { handle, qp, requireUser } from "../../../server/http";

/** Екран «Сьогодні» (запис 133). asked / offered / steps / tasks - скільки рядків показати в кожному списку */
export const GET = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "deals", "view");
  const limits = Object.fromEntries((["asked", "offered", "steps", "tasks"] as TodayKey[]).flatMap((k) => (Number(qp(req, k)) > 0 ? [[k, Number(qp(req, k))]] : [])));
  return todayData(db, u, { mine: qp(req, "who") === "mine", limits, tasks: can(u.permissions, "tasks", "view") });
});
