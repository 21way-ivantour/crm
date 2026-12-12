import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../../db/client";
import { setBoardOrder } from "../../../../domain/deals";
import { actorOf, body, handle, requireUser } from "../../../../server/http";

/** Порядок карток у колонці дошки, як менеджер поставив перетягуванням (запис 85) */
export const POST = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "deals", "edit");
  const b = await body(req, z.object({ stageId: z.string().uuid(), ids: z.array(z.string().uuid()).max(3000) }));
  return setBoardOrder(db, actorOf(u, req), b.stageId, b.ids);
});
