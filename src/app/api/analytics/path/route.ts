import type { NextRequest } from "next/server";
import { db } from "../../../../db/client";
import { clientPath } from "../../../../domain/analytics";
import { handle, qDate, qp, requireUser } from "../../../../server/http";

/** Шлях клієнта - графічна воронка за період (запис 112): ?from=&to=&direction=<id|none>&source=ads|organic */
export const GET = handle(async (req: NextRequest) => {
  await requireUser(req, "analytics", "view");
  const to = qDate(req, "to") ?? new Date();
  const from = qDate(req, "from") ?? new Date(to.getTime() - 30 * 86400_000);
  const d = qp(req, "direction");
  const s = qp(req, "source");
  return clientPath(db, {
    from, to,
    directionId: d === "none" || (d && /^[0-9a-f-]{36}$/i.test(d)) ? d : null,
    source: s === "ads" || s === "organic" ? s : null,
  });
});
