import type { NextRequest } from "next/server";
import { z } from "zod";
import { eq, sql } from "drizzle-orm";
import { db, schema } from "../../../../../db/client";
import { audit } from "../../../../../domain/audit";
import { AppError, notFound } from "../../../../../lib/errors";
import { permissionsSchema } from "../../../../../lib/permissions";
import { actorOf, body, handle, requireUser, type Ctx } from "../../../../../server/http";

export const PATCH = handle(async (req: NextRequest, ctx: Ctx<{ code: string }>) => {
  const u = await requireUser(req, "users", "edit");
  const { code } = await ctx.params;
  const b = await body(req, z.object({ name: z.string().trim().min(2).optional(), permissions: permissionsSchema.optional() }));
  if (code === "admin" && b.permissions) throw new AppError("admin_role", "Права адміністратора змінювати не можна - він має повний доступ");
  const [r] = await db.update(schema.roles).set({ ...b, updatedAt: new Date() }).where(eq(schema.roles.code, code)).returning();
  if (!r) throw notFound("Роль");
  await audit(db, actorOf(u, req), "role.updated", "role", r.id, b);
  return r;
});

/** Видалити роль можна, лише коли в ній нікого немає; адміністратора - ніколи */
export const DELETE = handle(async (req: NextRequest, ctx: Ctx<{ code: string }>) => {
  const u = await requireUser(req, "users", "edit");
  const { code } = await ctx.params;
  if (code === "admin") throw new AppError("admin_role", "Роль адміністратора видалити не можна");
  const r = await db.query.roles.findFirst({ where: eq(schema.roles.code, code) });
  if (!r) throw notFound("Роль");
  const [n] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.users).where(eq(schema.users.roleId, r.id));
  if ((n?.n ?? 0) > 0) throw new AppError("role_in_use", `У цій ролі ${n!.n} користувач(і). Спершу перенесіть їх в іншу роль`, 409);
  await db.update(schema.savedViews).set({ roleId: null }).where(eq(schema.savedViews.roleId, r.id));
  await db.delete(schema.roles).where(eq(schema.roles.id, r.id));
  await audit(db, actorOf(u, req), "role.deleted", "role", r.id, { name: r.name });
  return { ok: true };
});
