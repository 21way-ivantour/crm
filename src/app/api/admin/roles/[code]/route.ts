import type { NextRequest } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { db, schema } from "../../../../../db/client";
import { audit } from "../../../../../domain/audit";
import { notFound } from "../../../../../lib/errors";
import { permissionsSchema } from "../../../../../lib/permissions";
import { actorOf, body, handle, requireUser, type Ctx } from "../../../../../server/http";

export const PATCH = handle(async (req: NextRequest, ctx: Ctx<{ code: string }>) => {
  const u = await requireUser(req, "settings", "edit");
  const { code } = await ctx.params;
  const b = await body(req, z.object({ name: z.string().min(2).optional(), permissions: permissionsSchema.optional() }));
  const [r] = await db.update(schema.roles).set({ ...b, updatedAt: new Date() }).where(eq(schema.roles.code, code)).returning();
  if (!r) throw notFound("Роль");
  await audit(db, actorOf(u, req), "role.updated", "role", r.id, b);
  return r;
});
