import type { NextRequest } from "next/server";
import { db } from "../../../../db/client";
import { boardDeals, dealsStamp } from "../../../../domain/deals";
import { parseFilter } from "../../../../domain/filters";
import { handle, qp, requireUser } from "../../../../server/http";

/**
 * Дошка угод частинами: ?pipeline=…&f=<фільтр>&limits=<етап>:<скільки карток>,… → { columns, stamp }.
 * З ?stamp=<той самий> - { unchanged: true }: дошка опитує сервер кожні 5 с і тягне картки, лише коли щось змінилось.
 */
export const GET = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "deals", "view");
  const f = { pipelineCode: qp(req, "pipeline"), filter: parseFilter(qp(req, "f")) };
  const stamp = await dealsStamp(db, u, f);
  if (qp(req, "stamp") === stamp) return { unchanged: true, stamp };
  const limits = Object.fromEntries((qp(req, "limits") ?? "").split(",").filter(Boolean).slice(0, 60).map((x) => { const [id, n] = x.split(":"); return [id!, Number(n) || 0]; }));
  return { columns: await boardDeals(db, u, f, limits), stamp };
});
