import type { NextRequest } from "next/server";
import { db } from "../../../../../db/client";
import { markConversationRead } from "../../../../../domain/inbox";
import { handle, requireUser, type Ctx } from "../../../../../server/http";

export const POST = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  await requireUser(req, "chats", "view");
  await markConversationRead(db, (await ctx.params).id);
  return { ok: true };
});
