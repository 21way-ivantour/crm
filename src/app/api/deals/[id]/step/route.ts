import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../../../db/client";
import { assertDealAccess } from "../../../../../domain/access";
import { setStep } from "../../../../../domain/today";
import { actorOf, body, handle, requireUser, type Ctx } from "../../../../../server/http";

/** Наступний крок угоди (запис 133): дата і що зробити, «Зроблено» або «Відповідь не потрібна» */
export const POST = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "deals", "edit");
  const b = await body(req, z.object({
    day: z.string().regex(/^20\d{2}-\d{2}-\d{2}$/).nullish(), text: z.string().max(300).nullish(), done: z.boolean().optional(), noReply: z.boolean().optional(),
  }));
  const id = await assertDealAccess(db, u, (await ctx.params).id);
  return db.transaction((tx) => setStep(tx, actorOf(u, req), id, b));
});
