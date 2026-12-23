import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../../../db/client";
import { assertDealAccess } from "../../../../../domain/access";
import { deleteDeal } from "../../../../../domain/deals";
import { actorOf, body, handle, requireUser, type Ctx } from "../../../../../server/http";

/** Мʼяке видалення угоди: потрібне право «Видалення» в розділі «Угоди» і причина */
export const POST = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "deals", "delete");
  const b = await body(req, z.object({ reason: z.string().trim().min(2, "Вкажіть причину видалення") }));
  const isAdmin = u.permissions.sections.users?.includes("edit") ?? false;
  const id = await assertDealAccess(db, u, (await ctx.params).id);
  await db.transaction((tx) => deleteDeal(tx, actorOf(u, req), id, b.reason, { isAdmin }));
  return { ok: true };
});
