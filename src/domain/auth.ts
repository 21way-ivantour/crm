/**
 * Вхід лише за логіном і паролем, які видає адміністратор (без самостійної реєстрації і без входу через Google).
 * Запис 116: після 3 невдалих спроб - блокування на 30 хвилин (адміністратор може зняти раніше);
 * пароль від 12 символів, малі й великі літери та цифри; кожна спроба входу пишеться в журнал входів.
 * Сесія - випадковий токен у cookie, у базі лише його хеш.
 */
import bcrypt from "bcryptjs";
import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, gt, inArray, lt, ne, sql } from "drizzle-orm";
import { db, schema, type Executor } from "../db/client";
import { AppError, notFound } from "../lib/errors";
import { effectivePermissions, permissionsSchema, permissionsOverrideSchema, type Permissions } from "../lib/permissions";
import { audit, type Actor } from "./audit";

export const MAX_FAILED = 3;
export const LOCK_MINUTES = 30;
export const SESSION_DAYS = 14;

const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");

export const PASSWORD_RULE = "Щонайменше 12 символів: малі й великі літери та цифри";

export function validatePassword(pw: string) {
  if (pw.length < 12) throw new AppError("weak_password", "Пароль має містити щонайменше 12 символів");
  if (!/\d/.test(pw) || !/[a-zа-яіїєґ]/.test(pw) || !/[A-ZА-ЯІЇЄҐ]/.test(pw)) {
    throw new AppError("weak_password", "Пароль має містити малі й великі літери та цифри");
  }
}

export const hashPassword = (pw: string) => bcrypt.hash(pw, 11);

/** Тимчасовий пароль для нового користувача або скидання */
export function generateTempPassword(): string {
  const lower = "abcdefghjkmnpqrstuvwxyz", upper = "ABCDEFGHJKMNPQRSTUVWXYZ", digits = "23456789";
  const alphabet = lower + upper + digits;
  const bytes = randomBytes(16);
  let s = "";
  for (const b of bytes.subarray(0, 11)) s += alphabet[b % alphabet.length];
  // Гарантовано є мала, велика літера і цифра (правило запису 116)
  return s + lower[bytes[11]! % lower.length] + upper[bytes[12]! % upper.length] + digits[bytes[13]! % digits.length];
}

async function logLogin(ex: Executor, e: { userId: string | null; login: string; result: string; ip?: string; userAgent?: string }) {
  await ex.insert(schema.loginEvents).values({ userId: e.userId, login: e.login.slice(0, 80), result: e.result, ip: e.ip ?? null, userAgent: e.userAgent?.slice(0, 300) ?? null });
}

export type SessionUser = {
  id: string; login: string; fullName: string; roleId: string; roleCode: string; mustChangePassword: boolean; permissions: Permissions;
};

/** Перебір з однієї адреси: стільки невдалих спроб за вікно - і вхід з неї на цей час закрито */
export const IP_MAX_FAILED = 20;
export const IP_WINDOW_MINUTES = 15;

async function ipBlocked(ip: string | undefined) {
  if (!ip) return false;
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.loginEvents)
    .where(and(eq(schema.loginEvents.ip, ip), gt(schema.loginEvents.at, new Date(Date.now() - IP_WINDOW_MINUTES * 60_000)),
      inArray(schema.loginEvents.result, ["unknown_login", "bad_password", "locked_now"])));
  return (r?.n ?? 0) >= IP_MAX_FAILED;
}

export async function login(loginName: string, password: string, meta: { ip?: string; userAgent?: string } = {}) {
  const name = loginName.trim().toLowerCase();
  if (await ipBlocked(meta.ip)) {
    await logLogin(db, { userId: null, login: name, result: "ip_blocked", ...meta });
    throw new AppError("too_many", `Забагато невдалих спроб з цієї адреси. Спробуйте через ${IP_WINDOW_MINUTES} хв`, 429);
  }
  const u = await db.query.users.findFirst({ where: eq(schema.users.login, name) });
  const genericError = new AppError("bad_credentials", "Невірний логін або пароль", 401);
  if (!u) {
    await bcrypt.compare(password, "$2b$11$invalidinvalidinvalidinvalidinvalidinvalidinvalidinva"); // вирівнювання часу
    await logLogin(db, { userId: null, login: name, result: "unknown_login", ...meta });
    throw genericError;
  }
  const locked = async (until: Date) => {
    await logLogin(db, { userId: u.id, login: u.login, result: "locked", ...meta });
    const mins = Math.max(1, Math.ceil((until.getTime() - Date.now()) / 60_000));
    return new AppError("locked", `Забагато невдалих спроб. Спробуйте через ${mins} хв або попросіть адміністратора розблокувати вхід`, 429);
  };
  if (u.lockedUntil && u.lockedUntil > new Date()) throw await locked(u.lockedUntil);
  // Спробу рахуємо ДО перевірки пароля і одним запитом: паралельні спроби не проскочать повз ліміт
  const [attempt] = await db.update(schema.users).set({ failedAttempts: sql`${schema.users.failedAttempts} + 1` })
    .where(and(eq(schema.users.id, u.id), lt(schema.users.failedAttempts, MAX_FAILED))).returning({ n: schema.users.failedAttempts });
  const lockUntil = new Date(Date.now() + LOCK_MINUTES * 60_000);
  if (!attempt) {
    await db.update(schema.users).set({ failedAttempts: 0, lockedUntil: lockUntil }).where(eq(schema.users.id, u.id));
    throw await locked(lockUntil);
  }
  const ok = await bcrypt.compare(password, u.passwordHash);
  if (!ok) {
    const lockNow = attempt.n >= MAX_FAILED;
    if (lockNow) await db.update(schema.users).set({ failedAttempts: 0, lockedUntil: lockUntil }).where(eq(schema.users.id, u.id));
    await logLogin(db, { userId: u.id, login: u.login, result: lockNow ? "locked_now" : "bad_password", ...meta });
    await audit(db, { userId: u.id, ip: meta.ip }, lockNow ? "auth.locked" : "auth.failed", "user", u.id);
    throw genericError;
  }
  // Про блокування обліковки кажемо лише тому, хто знає пароль
  if (!u.isActive) {
    await db.update(schema.users).set({ failedAttempts: 0 }).where(eq(schema.users.id, u.id));
    await logLogin(db, { userId: u.id, login: u.login, result: "blocked", ...meta });
    throw new AppError("blocked", "Обліковий запис заблоковано. Зверніться до адміністратора", 403);
  }
  const token = randomBytes(32).toString("base64url");
  await db.transaction(async (tx) => {
    await tx.insert(schema.sessions).values({
      tokenHash: hashToken(token), userId: u.id, ip: meta.ip ?? null, userAgent: meta.userAgent ?? null,
      expiresAt: new Date(Date.now() + SESSION_DAYS * 86_400_000),
    });
    await tx.update(schema.users).set({ failedAttempts: 0, lockedUntil: null, lastLoginAt: new Date() }).where(eq(schema.users.id, u.id));
    await logLogin(tx, { userId: u.id, login: u.login, result: "ok", ...meta });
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

/** Прострочені сесії нікому не потрібні - фоновий обробник прибирає їх раз на годину */
export async function dropExpiredSessions() {
  const r = await db.delete(schema.sessions).where(lt(schema.sessions.expiresAt, new Date())).returning({ id: schema.sessions.userId });
  return r.length;
}

export async function logout(token: string, meta: { ip?: string; userAgent?: string } = {}) {
  const [s] = await db.delete(schema.sessions).where(eq(schema.sessions.tokenHash, hashToken(token))).returning({ userId: schema.sessions.userId });
  if (s) {
    const u = await db.query.users.findFirst({ where: eq(schema.users.id, s.userId) });
    if (u) await logLogin(db, { userId: u.id, login: u.login, result: "logout", ...meta });
  }
}

/** Зміна власного пароля; сесії на інших пристроях завершуються, поточна (keepToken) лишається */
export async function changeOwnPassword(userId: string, current: string, next: string, keepToken?: string) {
  const u = await db.query.users.findFirst({ where: eq(schema.users.id, userId) });
  if (!u) throw notFound("Користувача");
  if (!(await bcrypt.compare(current, u.passwordHash))) throw new AppError("bad_credentials", "Поточний пароль невірний", 400);
  validatePassword(next);
  if (current === next) throw new AppError("same_password", "Новий пароль має відрізнятися від поточного");
  await db.update(schema.users).set({ passwordHash: await hashPassword(next), mustChangePassword: false, updatedAt: new Date() })
    .where(eq(schema.users.id, userId));
  await db.delete(schema.sessions).where(and(eq(schema.sessions.userId, userId), keepToken ? ne(schema.sessions.tokenHash, hashToken(keepToken)) : undefined));
  await audit(db, { userId }, "auth.password_changed", "user", userId);
}

// ---------- Адміністрування користувачів ----------

export type NewUser = {
  login: string; fullName: string; roleCode: string; phone?: string; telegram?: string;
  /** Пароль задає адміністратор (запис 116); без нього система згенерує тимчасовий */
  password?: string; mustChangePassword?: boolean; permissionsOverride?: Partial<Permissions> | null;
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
    passwordHash: await hashPassword(password), mustChangePassword: input.password ? input.mustChangePassword ?? false : true, permissionsOverride: override,
  }).returning({ id: schema.users.id });
  await audit(ex, actor, "user.created", "user", u!.id, { login: loginName, role: role.code });
  // Пароль, заданий адміністратором, назад не показуємо - він його вже знає
  return { id: u!.id, login: loginName, temporaryPassword: input.password ? null : password };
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

/** Адміністратор задає пароль сам (запис 116); усі сесії працівника завершуються */
export async function setPasswordByAdmin(ex: Executor, actor: Actor, userId: string, password: string, mustChange: boolean) {
  validatePassword(password);
  const u = await ex.query.users.findFirst({ where: eq(schema.users.id, userId) });
  if (!u) throw notFound("Користувача");
  await ex.update(schema.users).set({ passwordHash: await hashPassword(password), mustChangePassword: mustChange, failedAttempts: 0, lockedUntil: null, updatedAt: new Date() })
    .where(eq(schema.users.id, userId));
  await ex.delete(schema.sessions).where(eq(schema.sessions.userId, userId));
  await audit(ex, actor, "user.password_set", "user", userId, { mustChange });
}

/** Зняти блокування входу після невдалих спроб, не чекаючи 30 хвилин */
export async function unlockLogin(ex: Executor, actor: Actor, userId: string) {
  await ex.update(schema.users).set({ failedAttempts: 0, lockedUntil: null }).where(eq(schema.users.id, userId));
  await audit(ex, actor, "user.unlocked", "user", userId);
}

export async function listLogins(userId: string, limit = 200) {
  return db.select({ at: schema.loginEvents.at, result: schema.loginEvents.result, ip: schema.loginEvents.ip, userAgent: schema.loginEvents.userAgent })
    .from(schema.loginEvents).where(eq(schema.loginEvents.userId, userId)).orderBy(desc(schema.loginEvents.at)).limit(limit);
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
