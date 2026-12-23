import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../../../db/client";
import { assertClientAccess } from "../../../../../domain/access";
import { addManualContact } from "../../../../../domain/clients";
import { actorOf, body, handle, requireUser, type Ctx } from "../../../../../server/http";

export const POST = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "clients", "edit");
  const b = await body(req, z.object({ kind: z.enum(["phone", "email"]), value: z.string() }));
  const id = await assertClientAccess(db, u, (await ctx.params).id);
  return db.transaction((tx) => addManualContact(tx, actorOf(u, req), id, b.kind, b.value));
});
