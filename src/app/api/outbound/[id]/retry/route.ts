import type { NextRequest } from "next/server";
import { db } from "../../../../../db/client";
import { retryOutbound, sendOne } from "../../../../../domain/outbound";
import { handle, requireUser, type Ctx } from "../../../../../server/http";

export const POST = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  await requireUser(req, "chats", "create");
  const id = (await ctx.params).id;
  await retryOutbound(db, id);
  return sendOne(id);
});
