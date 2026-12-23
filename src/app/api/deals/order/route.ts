import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../../db/client";
import { assertDealAccess } from "../../../../domain/access";
import { placeOnBoard } from "../../../../domain/deals";
import { actorOf, body, handle, requireUser } from "../../../../server/http";

/** Місце картки в колонці дошки після перетягування (запис 85): одразу після картки afterId, null - на початку */
export const POST = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "deals", "edit");
  const b = await body(req, z.object({ dealId: z.string().uuid(), stageId: z.string().uuid(), afterId: z.string().uuid().nullable() }));
  await assertDealAccess(db, u, b.dealId);
  return db.transaction((tx) => placeOnBoard(tx, actorOf(u, req), b.dealId, b.stageId, b.afterId));
});
