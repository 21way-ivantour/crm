import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../db/client";
import { createDeal, listDeals } from "../../../domain/deals";
import { parseFilter } from "../../../domain/filters";
import { forbidden } from "../../../lib/errors";
import { canUsePipeline } from "../../../lib/permissions";
import { actorOf, body, handle, qp, requireUser } from "../../../server/http";

export const GET = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "deals", "view");
  return listDeals(db, u, {
    pipelineCode: qp(req, "pipeline"), stageId: qp(req, "stageId"), responsibleUserId: qp(req, "responsible"),
    status: qp(req, "status") as "open" | undefined, inquiryType: qp(req, "inquiryType") as never,
    unreadOnly: qp(req, "unread") === "1", limit: Number(qp(req, "limit") ?? 100), offset: Number(qp(req, "offset") ?? 0),
    filter: parseFilter(qp(req, "f")),
  });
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
