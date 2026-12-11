import type { NextRequest } from "next/server";
import { db } from "../../../../db/client";
import { deleteNote } from "../../../../domain/workspace";
import { actorOf, handle, requireUser, type Ctx } from "../../../../server/http";

export const DELETE = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "chats", "view");
  const id = (await ctx.params).id;
  await db.transaction((tx) => deleteNote(tx, actorOf(u, req), id, { isAdmin: u.permissions.sections.users?.includes("edit") ?? false }));
  return { ok: true };
});
