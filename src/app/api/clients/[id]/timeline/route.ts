import type { NextRequest } from "next/server";
import { db } from "../../../../../db/client";
import { resolveClientId } from "../../../../../domain/clients";
import { clientTimeline } from "../../../../../domain/inbox";
import { handle, requireUser, type Ctx } from "../../../../../server/http";

/** Загальна стрічка клієнта по всіх месенджерах */
export const GET = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  await requireUser(req, "chats", "view");
  return clientTimeline(db, await resolveClientId(db, (await ctx.params).id), 500);
});
