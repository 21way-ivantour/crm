import type { NextRequest } from "next/server";
import { db } from "../../../../../db/client";
import { clientFeed } from "../../../../../domain/workspace";
import { handle, qp, requireUser, type Ctx } from "../../../../../server/http";

/** Робоче місце: канали клієнта і стрічка (?conversation=<id> - один канал, без нього - «Уся переписка») */
export const GET = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "chats", "view");
  return clientFeed(db, u, (await ctx.params).id, qp(req, "conversation") ?? null);
});
