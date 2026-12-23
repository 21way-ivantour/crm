import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../../../db/client";
import { assertClientAccess } from "../../../../../domain/access";
import { addNote } from "../../../../../domain/workspace";
import { actorOf, body, handle, requireUser, type Ctx } from "../../../../../server/http";

export const POST = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "chats", "view");
  const b = await body(req, z.object({ text: z.string().min(1), conversationId: z.string().uuid().nullish(), dealId: z.string().uuid().nullish() }));
  const clientId = await assertClientAccess(db, u, (await ctx.params).id);
  return db.transaction((tx) => addNote(tx, actorOf(u, req), { clientId, ...b }));
});
