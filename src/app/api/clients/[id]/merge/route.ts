import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../../../db/client";
import { assertClientAccess } from "../../../../../domain/access";
import { mergeClients } from "../../../../../domain/clients";
import { actorOf, body, handle, requireUser, type Ctx } from "../../../../../server/http";

/** Обʼєднати іншого клієнта (otherClientId) з цим (головна картка - поточна) */
export const POST = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "clients", "edit");
  const b = await body(req, z.object({ otherClientId: z.string().uuid(), reason: z.string().default("Вручну") }));
  const id = await assertClientAccess(db, u, (await ctx.params).id);
  await assertClientAccess(db, u, b.otherClientId);
  return db.transaction((tx) => mergeClients(tx, actorOf(u, req), id, b.otherClientId, b.reason));
});
