import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../../../db/client";
import { assignConversation } from "../../../../../domain/inbox";
import { body, handle, requireUser, type Ctx } from "../../../../../server/http";

export const POST = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  await requireUser(req, "chats", "edit");
  const b = await body(req, z.object({ userId: z.string().uuid().nullable() }));
  await assignConversation(db, (await ctx.params).id, b.userId);
  return { ok: true };
});
