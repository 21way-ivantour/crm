import type { NextRequest } from "next/server";
import { db } from "../../../../../db/client";
import { assertClientAccess } from "../../../../../domain/access";
import { clientFeed, feedStamp } from "../../../../../domain/workspace";
import { handle, qp, requireUser, type Ctx } from "../../../../../server/http";

/**
 * Робоче місце: канали клієнта і стрічка (?conversation=<id> - один канал, без нього - «Уся переписка»).
 * ?stamp=<відбиток> - якщо нічого не змінилось, відповідь { unchanged: true } без збирання стрічки.
 */
export const GET = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "chats", "view");
  const conversation = qp(req, "conversation") ?? null;
  const clientId = await assertClientAccess(db, u, (await ctx.params).id);
  const stamp = `${u.id}|${await feedStamp(db, clientId, conversation)}`;
  if (qp(req, "stamp") === stamp) return { unchanged: true, stamp };
  return { ...(await clientFeed(db, u, clientId, conversation)), stamp };
});
