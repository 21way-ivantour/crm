import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../db/client";
import { createDeal, dealsStamp, listDeals } from "../../../domain/deals";
import { parseFilter } from "../../../domain/filters";
import { forbidden } from "../../../lib/errors";
import { canUsePipeline } from "../../../lib/permissions";
import { actorOf, body, handle, qp, requireUser } from "../../../server/http";

export const GET = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "deals", "view");
  const f = {
    pipelineCode: qp(req, "pipeline"), stageId: qp(req, "stageId"), responsibleUserId: qp(req, "responsible"),
    status: qp(req, "status") as "open" | undefined, inquiryType: qp(req, "inquiryType") as never,
    unreadOnly: qp(req, "unread") === "1", limit: Number(qp(req, "limit") ?? 100), offset: Number(qp(req, "offset") ?? 0),
    filter: parseFilter(qp(req, "f")), board: qp(req, "board") === "1",
  };
  // Дошка: ?board=1 віддає { rows, stamp }; з ?stamp=<той самий> - { unchanged: true }
  if (!f.board) return listDeals(db, u, f);
  const stamp = await dealsStamp(db, u, f);
  if (qp(req, "stamp") === stamp) return { unchanged: true, stamp };
  return { rows: await listDeals(db, u, f), stamp };
});

export const POST = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "deals", "create");
  const b = await body(req, z.object({
    clientId: z.string().uuid(), pipelineCode: z.string().default("main"), stageCode: z.string().optional(), title: z.string().optional(),
    directionId: z.string().uuid().nullish(), departureId: z.string().uuid().nullish(), amountEur: z.string().regex(/^\d+(\.\d{1,2})?$/).nullish(),
  }));
  if (!canUsePipeline(u.permissions, b.pipelineCode)) throw forbidden();
  return db.transaction((tx) => createDeal(tx, actorOf(u, req), { ...b, responsibleUserId: u.id }));
});
