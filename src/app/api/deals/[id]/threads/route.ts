import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../../../db/client";
import { assertDealAccess } from "../../../../../domain/access";
import { setFromThreads } from "../../../../../domain/deals";
import { actorOf, body, handle, requireUser, type Ctx } from "../../../../../server/http";

/** Кнопка «Прийшов з Threads» у «Маркетингу» (запис 138) */
export const POST = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "deals", "edit");
  const { on } = await body(req, z.object({ on: z.boolean() }));
  const id = await assertDealAccess(db, u, (await ctx.params).id);
  return db.transaction((tx) => setFromThreads(tx, actorOf(u, req), id, on));
});
