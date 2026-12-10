import type { NextRequest } from "next/server";
import { retryEvent } from "../../../../../domain/events";
import { handle, requireUser, type Ctx } from "../../../../../server/http";

export const POST = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  await requireUser(req, "settings", "edit");
  return { status: await retryEvent(Number((await ctx.params).id)) };
});
