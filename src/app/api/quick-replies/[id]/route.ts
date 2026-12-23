import type { NextRequest } from "next/server";
import { db } from "../../../../db/client";
import { deleteQuickReply, saveQuickReply } from "../../../../domain/quickReplies";
import { quickBody } from "../../../../server/schemas";
import { actorOf, body, handle, requireUser, uuid, type Ctx } from "../../../../server/http";

export const PUT = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "chats", "create");
  const b = await body(req, quickBody);
  const id = uuid.parse((await ctx.params).id);
  return db.transaction((tx) => saveQuickReply(tx, u, actorOf(u, req), id, b));
});

export const DELETE = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "chats", "create");
  const id = uuid.parse((await ctx.params).id);
  return db.transaction((tx) => deleteQuickReply(tx, u, actorOf(u, req), id));
});
