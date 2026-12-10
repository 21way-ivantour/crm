import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../../../db/client";
import { updateUser } from "../../../../../domain/auth";
import { permissionsOverrideSchema } from "../../../../../lib/permissions";
import { actorOf, body, handle, requireUser, type Ctx } from "../../../../../server/http";

export const PATCH = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "users", "edit");
  const { id } = await ctx.params;
  const b = await body(req, z.object({
    fullName: z.string().min(2).optional(), phone: z.string().nullish(), telegram: z.string().nullish(), roleCode: z.string().optional(),
    permissionsOverride: permissionsOverrideSchema.nullish(),
  }));
  await updateUser(db, actorOf(u, req), id, b);
  return { ok: true };
});
