import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../../../db/client";
import { linkConversationToClient } from "../../../../../domain/inbox";
import { actorOf, body, handle, requireUser, type Ctx } from "../../../../../server/http";

/** Привʼязати діалог до наявного клієнта (склейка, яку можна скасувати) */
export const POST = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "clients", "edit");
  const b = await body(req, z.object({ clientId: z.string().uuid() }));
  const id = (await ctx.params).id;
  const merge = await db.transaction((tx) => linkConversationToClient(tx, actorOf(u, req), id, b.clientId));
  return { ok: true, mergeId: merge?.id ?? null };
});
