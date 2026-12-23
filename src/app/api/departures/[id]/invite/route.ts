import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../../../db/client";
import { assertClientAccess } from "../../../../../domain/access";
import { inviteList, markInvited } from "../../../../../domain/invite";
import { canSee } from "../../../../../lib/permissions";
import { actorOf, body, handle, requireUser, uuid, type Ctx } from "../../../../../server/http";

/** «Кого запросити» (запис 133): хто питав про цей напрямок і не купив */
export const GET = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "deals", "view");
  const r = await inviteList(db, u, uuid.parse((await ctx.params).id));
  return canSee(u.permissions, "contacts") ? r : { ...r, rows: r.rows.map((x) => ({ ...x, phone: null })) };
});

export const POST = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "deals", "edit");
  const b = await body(req, z.object({ clientId: uuid, invited: z.boolean() }));
  const id = uuid.parse((await ctx.params).id);
  const clientId = await assertClientAccess(db, u, b.clientId);
  return db.transaction((tx) => markInvited(tx, actorOf(u, req), id, [clientId], b.invited));
});
