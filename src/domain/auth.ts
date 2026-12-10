/**
 * Вхід лише за логіном і паролем, які видає адміністратор (без самостійної реєстрації і без входу через Google).
 * Після 5 невдалих спроб - блокування на 15 хвилин. Сесія - випадковий токен у cookie, у базі лише його хеш.
 */
import bcrypt from "bcryptjs";
import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt } from "drizzle-orm";
import { db, schema, type Executor } from "../db/client";
import { AppError, notFound } from "../lib/errors";
import { effectivePermissions, permissionsSchema, permissionsOverrideSchema, type Permissions } from "../lib/permissions";
import { audit, type Actor } from "./audit";

export const MAX_FAILED = 5;
export const LOCK_MINUTES = 15;
export const SESSION_DAYS = 14;

const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");

export function validatePassword(pw: string) {
  if (pw.length < 10) throw new AppError("weak_password", "Пароль має містити щонайменше 10 символів");
  if (!/\d/.test(pw) || !/[a-zA-Zа-яА-ЯіїєґІЇЄҐ]/.test(pw)) {
    throw new AppError("weak_password", "Пароль має містити літери та цифри");
  }
}

export const hashPassword = (pw: string) => bcrypt.hash(pw, 11);

/** Тимчасовий пароль для нового користувача або скидання */
export function generateTempPassword(): string {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789";
  const bytes = randomBytes(12);
  let s = "";
  for (const b of bytes) s += alphabet[b % alphabet.length];
  return s.slice(0, 10) + String(bytes[0]! % 10) + String(bytes[1]! % 10);
}

export type SessionUser = {
  id: string; login: string; fullName: string; roleId: string; roleCode: string; mustChangePassword: boolean; permissions: Permissions;
};

export async function login(loginName: string, password: string, meta: { ip?: string; userAgent?: string } = {}) {
  const u = await db.query.users.findFirst({ where: eq(schema.users.login, loginName.trim().toLowerCase()) });
  const genericError = new AppError("bad_credentials", "Невірний логін або пароль", 401);
  if (!u) {
    await bcrypt.compare(password, "$2b$11$invalidinvalidinvalidinvalidinvalidinvalidinvalidinva"); // вирівнювання часу
    throw genericError;
  }
  if (!u.isActive) throw new AppError("blocked", "Обліковий запис заблоковано. Зверніться до адміністратора", 403);
  if (u.lockedUntil && u.lockedUntil > new Date()) {
    throw new AppError("locked", `Забагато невдалих спроб. Спробуйте через ${LOCK_MINUTES} хвилин`, 429);
  }
  const ok = await bcrypt.compare(password, u.passwordHash);
  if (!ok) {
    const failed = u.failedAttempts + 1;
    await db.update(schema.users).set({
      failedAttempts: failed >= MAX_FAILED ? 0 : failed,
      lockedUntil: failed >= MAX_FAILED ? new Date(Date.now() + LOCK_MINUTES * 60_000) : u.lockedUntil,
    }).where(eq(schema.users.id, u.id));
    await audit(db, { userId: u.id, ip: meta.ip }, failed >= MAX_FAILED ? "auth.locked" : "auth.failed", "user", u.id);
    throw genericError;
  }
  const token = randomBytes(32).toString("base64url");
  await db.transaction(async (tx) => {
    await tx.insert(schema.sessions).values({
      tokenHash: hashToken(token), userId: u.id, ip: meta.ip ?? null, userAgent: meta.userAgent ?? null,
      expiresAt: new Date(Date.now() + SESSION_DAYS * 86_400_000),
    });
    await tx.update(schema.users).set({ failedAttempts: 0, lockedUntil: null, lastLoginAt: new Date() }).where(eq(schema.users.id, u.id));
    await audit(tx, { userId: u.id, ip: meta.ip }, "auth.login", "user", u.id);
  });
  return { token, mustChangePassword: u.mustChangePassword };
}

export async function getSessionUser(token: string | undefined | null): Promise<SessionUser | null> {
  if (!token) return null;
  const s = await db.query.sessions.findFirst({
    where: and(eq(schema.sessions.tokenHash, hashToken(token)), gt(schema.sessions.expiresAt, new Date())),
  });
  if (!s) return null;
  const u = await db.query.users.findFirst({ where: eq(schema.users.id, s.userId) });
  if (!u || !u.isActive) return null;
  const role = await db.query.roles.findFirst({ where: eq(schema.roles.id, u.roleId) });
  if (!role) return null;
  if (Date.now() - s.lastSeenAt.getTime() > 5 * 60_000) {
    await db.update(schema.sessions).set({ lastSeenAt: new Date() }).where(eq(schema.sessions.tokenHash, s.tokenHash));
  }
  return {
    id: u.id, login: u.login, fullName: u.fullName, roleId: role.id, roleCode: role.code, mustChangePassword: u.mustChangePassword,
    permissions: effectivePermissions(
      permissionsSchema.parse(role.permissions),
      u.permissionsOverride ? permissionsOverrideSchema.parse(u.permissionsOverride) : null,
    ),
  };
}

export async function logout(token: string) {
  await db.delete(schema.sessions).where(eq(schema.sessions.tokenHash, hashToken(token)));
}

export async function changeOwnPassword(userId: string, current: string, next: string) {
  const u = await db.query.users.findFirst({ where: eq(schema.users.id, userId) });
  if (!u) throw notFound("Користувача");
  if (!(await bcrypt.compare(current, u.passwordHash))) throw new AppError("bad_credentials", "Поточний пароль невірний", 400);
  validatePassword(next);
  if (current === next) throw new AppError("same_password", "Новий пароль має відрізнятися від поточного");
  await db.update(schema.users).set({ passwordHash: await hashPassword(next), mustChangePassword: false, updatedAt: new Date() })
    .where(eq(schema.users.id, userId));
  await audit(db, { userId }, "auth.password_changed", "user", userId);
}

// ---------- Адміністрування користувачів ----------

export type NewUser = {
  login: string; fullName: string; roleCode: string; phone?: string; telegram?: string;
  password?: string; permissionsOverride?: Partial<Permissions> | null;
};

/** Створює користувача. Якщо пароль не задано - генерує тимчасовий і повертає його адміністратору один раз. */
export async function createUser(ex: Executor, actor: Actor, input: NewUser) {
  const loginName = input.login.trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,40}$/.test(loginName)) {
    throw new AppError("bad_login", "Логін: 3-40 символів, латинські літери, цифри, крапка, дефіс");
  }
  const exists = await ex.query.users.findFirst({ where: eq(schema.users.login, loginName) });
  if (exists) throw new AppError("login_taken", "Такий логін уже існує", 409);
  const role = await ex.query.roles.findFirst({ where: eq(schema.roles.code, input.roleCode) });
  if (!role) throw notFound("Роль");
  const password = input.password ?? generateTempPassword();
  validatePassword(password);
  const override = input.permissionsOverride ? permissionsOverrideSchema.parse(input.permissionsOverride) : null;
  const [u] = await ex.insert(schema.users).values({
    login: loginName, fullName: input.fullName, roleId: role.id, phone: input.phone, telegram: input.telegram,
    passwordHash: await hashPassword(password), mustChangePassword: true, permissionsOverride: override,
  }).returning({ id: schema.users.id });
  await audit(ex, actor, "user.created", "user", u!.id, { login: loginName, role: role.code });
  return { id: u!.id, login: loginName, temporaryPassword: password };
}

export async function updateUser(ex: Executor, actor: Actor, userId: string, patch: {
  fullName?: string; phone?: string | null; telegram?: string | null; roleCode?: string;
  permissionsOverride?: Partial<Permissions> | null;
}) {
  const u = await ex.query.users.findFirst({ where: eq(schema.users.id, userId) });
  if (!u) throw notFound("Користувача");
  const set: Partial<typeof schema.users.$inferInsert> = { updatedAt: new Date() };
  if (patch.fullName !== undefined) set.fullName = patch.fullName;
  if (patch.phone !== undefined) set.phone = patch.phone;
  if (patch.telegram !== undefined) set.telegram = patch.telegram;
  if (patch.roleCode) {
    const role = await ex.query.roles.findFirst({ where: eq(schema.roles.code, patch.roleCode) });
    if (!role) throw notFound("Роль");
    set.roleId = role.id;
  }
  if (patch.permissionsOverride !== undefined) {
    set.permissionsOverride = patch.permissionsOverride ? permissionsOverrideSchema.parse(patch.permissionsOverride) : null;
  }
  await ex.update(schema.users).set(set).where(eq(schema.users.id, userId));
  await audit(ex, actor, "user.updated", "user", userId, patch);
}

export async function resetPassword(ex: Executor, actor: Actor, userId: string) {
  const temp = generateTempPassword();
  await ex.update(schema.users).set({ passwordHash: await hashPassword(temp), mustChangePassword: true, failedAttempts: 0, lockedUntil: null })
    .where(eq(schema.users.id, userId));
  await ex.delete(schema.sessions).where(eq(schema.sessions.userId, userId));
  await audit(ex, actor, "user.password_reset", "user", userId);
  return temp;
}

/**
 * Блокування (звільнення): доступ закривається одразу, усі сесії завершуються,
 * відкриті угоди, клієнти і задачі передаються іншому співробітнику.
 */
export async function blockUser(ex: Executor, actor: Actor, userId: string, transferToUserId?: string) {
  if (actor.userId === userId) throw new AppError("self_block", "Не можна заблокувати самого себе");
  await ex.update(schema.users).set({ isActive: false, updatedAt: new Date() }).where(eq(schema.users.id, userId));
  await ex.delete(schema.sessions).where(eq(schema.sessions.userId, userId));
  if (transferToUserId) {
    await ex.update(schema.deals).set({ responsibleUserId: transferToUserId })
      .where(and(eq(schema.deals.responsibleUserId, userId), eq(schema.deals.status, "open")));
    await ex.update(schema.clients).set({ responsibleUserId: transferToUserId }).where(eq(schema.clients.responsibleUserId, userId));
    await ex.update(schema.tasks).set({ assigneeUserId: transferToUserId })
      .where(and(eq(schema.tasks.assigneeUserId, userId), eq(schema.tasks.status, "open")));
    await ex.update(schema.conversations).set({ assignedUserId: transferToUserId }).where(eq(schema.conversations.assignedUserId, userId));
  }
  await audit(ex, actor, "user.blocked", "user", userId, { transferToUserId });
}

export async function unblockUser(ex: Executor, actor: Actor, userId: string) {
  await ex.update(schema.users).set({ isActive: true, failedAttempts: 0, lockedUntil: null }).where(eq(schema.users.id, userId));
  await audit(ex, actor, "user.unblocked", "user", userId);
}

export async function listSessions(userId: string) {
  return db.select({
    createdAt: schema.sessions.createdAt, lastSeenAt: schema.sessions.lastSeenAt,
    ip: schema.sessions.ip, userAgent: schema.sessions.userAgent, expiresAt: schema.sessions.expiresAt,
  }).from(schema.sessions).where(eq(schema.sessions.userId, userId));
}

export async function revokeAllSessions(ex: Executor, actor: Actor, userId: string) {
  await ex.delete(schema.sessions).where(eq(schema.sessions.userId, userId));
  await audit(ex, actor, "user.sessions_revoked", "user", userId);
}
