import type { NextRequest } from "next/server";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { db, schema } from "../../../../db/client";
import { audit } from "../../../../domain/audit";
import { filterSchema } from "../../../../domain/filters";
import { notFound } from "../../../../lib/errors";
import { actorOf, body, handle, requireUser, type Ctx } from "../../../../server/http";

export const PATCH = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "clients", "edit");
  const b = await body(req, z.object({ name: z.string().trim().min(1).optional(), filters: filterSchema.optional() }));
  const id = (await ctx.params).id;
  const [v] = await db.update(schema.savedViews).set(b).where(and(eq(schema.savedViews.id, id), eq(schema.savedViews.entity, "cluster"))).returning();
  if (!v) throw notFound("Кластер");
  await audit(db, actorOf(u, req), "cluster.update", "cluster", id);
  return v;
});

export const DELETE = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "clients", "edit");
  const id = (await ctx.params).id;
  await db.delete(schema.savedViews).where(and(eq(schema.savedViews.id, id), eq(schema.savedViews.entity, "cluster")));
  await audit(db, actorOf(u, req), "cluster.delete", "cluster", id);
  return { ok: true };
});
