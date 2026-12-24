import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../../../db/client";
import { assertDealAccess } from "../../../../../domain/access";
import { noReply, remindLater } from "../../../../../domain/today";
import { actorOf, body, handle, requireUser, type Ctx } from "../../../../../server/http";

/** Кнопки екрана «Сьогодні»: «Відповідь не потрібна» або задача «Повторний доторк» через стільки днів */
export const POST = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "deals", "edit");
  const b = await body(req, z.union([z.object({ noReply: z.literal(true) }), z.object({ remindInDays: z.number().int().min(1).max(90) })]));
  if ("remindInDays" in b) await requireUser(req, "tasks", "edit");
  const id = await assertDealAccess(db, u, (await ctx.params).id);
  return db.transaction((tx) => ("noReply" in b ? noReply(tx, actorOf(u, req), id) : remindLater(tx, actorOf(u, req), id, b.remindInDays)));
});
