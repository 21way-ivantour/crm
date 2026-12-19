import type { NextRequest } from "next/server";
import { z } from "zod";
import { asc, eq, sql } from "drizzle-orm";
import { db, schema } from "../../../../db/client";
import { createUser } from "../../../../domain/auth";
import { permissionsOverrideSchema } from "../../../../lib/permissions";
import { actorOf, body, handle, requireUser } from "../../../../server/http";

export const GET = handle(async (req: NextRequest) => {
  await requireUser(req, "users", "view");
  return db.select({
    id: schema.users.id, login: schema.users.login, fullName: schema.users.fullName, phone: schema.users.phone, telegram: schema.users.telegram,
    isActive: schema.users.isActive, lastLoginAt: schema.users.lastLoginAt, roleCode: schema.roles.code, roleName: schema.roles.name,
    permissionsOverride: schema.users.permissionsOverride, lockedUntil: schema.users.lockedUntil, hasAvatar: sql<boolean>`${schema.users.avatarKey} is not null`,
  }).from(schema.users).innerJoin(schema.roles, eq(schema.roles.id, schema.users.roleId)).orderBy(asc(schema.users.fullName));
});

export const POST = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "users", "create");
  const b = await body(req, z.object({
    login: z.string(), fullName: z.string().min(2), roleCode: z.string(), phone: z.string().optional(), telegram: z.string().optional(),
    password: z.string().optional(), mustChangePassword: z.boolean().optional(),
    permissionsOverride: permissionsOverrideSchema.nullish(),
  }));
  // Пароль задає адміністратор (запис 116); якщо не задав - тимчасовий показується один раз
  return db.transaction((tx) => createUser(tx, actorOf(u, req), b));
});
