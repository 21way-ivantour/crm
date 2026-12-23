import type { NextRequest } from "next/server";
import { z } from "zod";
import { and, asc, eq, sql } from "drizzle-orm";
import { db, schema } from "../../../../db/client";
import { audit } from "../../../../domain/audit";
import { AppError, notFound } from "../../../../lib/errors";
import { ACTIONS, SECTIONS, SENSITIVE, permissionsSchema } from "../../../../lib/permissions";
import { actorOf, body, handle, requireUser } from "../../../../server/http";

/** Ролі (пресети прав) і довідник прав для екранів «Користувачі» і «Ролі» */
export const GET = handle(async (req: NextRequest) => {
  await requireUser(req, "users", "view");
  const rows = await db.select({ role: schema.roles, usersCount: sql<number>`count(${schema.users.id})::int` }).from(schema.roles)
    .leftJoin(schema.users, and(eq(schema.users.roleId, schema.roles.id), eq(schema.users.isActive, true)))
    .groupBy(schema.roles.id).orderBy(asc(schema.roles.name));
  return { roles: rows.map((r) => ({ ...r.role, usersCount: r.usersCount })), sections: SECTIONS, actions: ACTIONS, sensitive: SENSITIVE };
});

/** Нова роль (запис 116): назва і права (зазвичай копія іншої ролі, далі галочки) */
export const POST = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "users", "edit");
  const b = await body(req, z.object({ name: z.string().trim().min(2, "Вкажіть назву ролі"), permissions: permissionsSchema }));
  const exists = await db.query.roles.findFirst({ where: eq(schema.roles.name, b.name) });
  if (exists) throw new AppError("role_exists", "Роль з такою назвою вже є", 409);
  const code = `r_${Date.now().toString(36)}`;
  const [r] = await db.insert(schema.roles).values({ code, name: b.name, permissions: b.permissions, isSystem: false }).returning();
  if (!r) throw notFound("Роль");
  await audit(db, actorOf(u, req), "role.created", "role", r.id, { name: b.name });
  return r;
});
