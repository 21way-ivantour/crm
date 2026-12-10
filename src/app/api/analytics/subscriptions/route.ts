import type { NextRequest } from "next/server";
import { db } from "../../../../db/client";
import { subscriptionConversion } from "../../../../domain/analytics";
import { handle, qDate, requireUser } from "../../../../server/http";

export const GET = handle(async (req: NextRequest) => {
  await requireUser(req, "analytics", "view");
  const to = qDate(req, "to") ?? new Date();
  const from = qDate(req, "from") ?? new Date(to.getTime() - 30 * 86400_000);
  return subscriptionConversion(db, from, to);
});
