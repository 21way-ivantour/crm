import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../../../db/client";
import { markAdvance } from "../../../../../domain/deals";
import { actorOf, body, handle, requireUser, type Ctx } from "../../../../../server/http";

/** «Аванс отримано»: людина стає клієнтом, угода переходить у воронку «Продукт» */
export const POST = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "deals", "edit");
  const b = await body(req, z.object({
    amountEur: z.string().regex(/^\d+(\.\d{1,2})?$/).nullable().optional(),
    paidAt: z.string().optional(),
  }));
  const id = (await ctx.params).id;
  const paidAt = b.paidAt ? new Date(b.paidAt) : undefined;
  return db.transaction((tx) => markAdvance(tx, actorOf(u, req), id, { amountEur: b.amountEur ?? null, paidAt: paidAt && !isNaN(+paidAt) ? paidAt : undefined }));
});
