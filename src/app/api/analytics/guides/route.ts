import type { NextRequest } from "next/server";
import { db } from "../../../../db/client";
import { guideStats } from "../../../../domain/guides";
import { handle, qDate, requireUser } from "../../../../server/http";

/** Гайди за період (запис 127): запросили, надіслано, відкрили, угоди і броні після гайду - по кожному гайду. ?from=&to= */
export const GET = handle(async (req: NextRequest) => {
  await requireUser(req, "analytics", "view");
  const to = qDate(req, "to") ?? new Date();
  const from = qDate(req, "from") ?? new Date(to.getTime() - 30 * 86400_000);
  return guideStats(db, { from, to });
});
