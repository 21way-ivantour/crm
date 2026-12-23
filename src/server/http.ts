/** Спільні помічники для API: сесія з cookie, перевірка прав, помилки українською */
import { NextResponse, type NextRequest } from "next/server";
import { z, ZodError } from "zod";
import { getSessionUser, type SessionUser } from "../domain/auth";
import { AppError, forbidden, unauthorized } from "../lib/errors";
import { can, type Action, type Section } from "../lib/permissions";
import type { Actor } from "../domain/audit";

export const SESSION_COOKIE = "crm_session";

export type Ctx<P = Record<string, string>> = { params: Promise<P> };

export function ipOf(req: NextRequest) {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? req.headers.get("x-real-ip") ?? null;
}

export async function currentUser(req: NextRequest): Promise<SessionUser> {
  const u = await getSessionUser(req.cookies.get(SESSION_COOKIE)?.value);
  if (!u) throw unauthorized();
  return u;
}

/** Користувач із правом на дію; поки не змінено тимчасовий пароль - доступ лише до зміни пароля */
export async function requireUser(req: NextRequest, section?: Section, action: Action = "view"): Promise<SessionUser> {
  const u = await currentUser(req);
  if (u.mustChangePassword) throw new AppError("must_change_password", "Спершу змініть тимчасовий пароль", 403);
  if (section && !can(u.permissions, section, action)) throw forbidden();
  return u;
}

export const actorOf = (u: SessionUser, req: NextRequest): Actor => ({ userId: u.id, ip: ipOf(req) });

/** Тіло запиту від зовнішнього сервісу з обмеженням розміру; null - завелике */
export async function readLimited(req: NextRequest, maxBytes: number): Promise<string | null> {
  if (Number(req.headers.get("content-length") ?? 0) > maxBytes) return null;
  if (!req.body) return "";
  const reader = req.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) { await reader.cancel().catch(() => {}); return null; }
    parts.push(value);
  }
  return Buffer.concat(parts).toString("utf8");
}

export async function body<T extends z.ZodTypeAny>(req: NextRequest, schema: T): Promise<z.infer<T>> {
  let raw: unknown;
  try { raw = await req.json(); } catch { throw new AppError("bad_json", "Некоректний запит"); }
  return schema.parse(raw);
}

export function handle<P>(fn: (req: NextRequest, ctx: Ctx<P>) => Promise<unknown>) {
  return async (req: NextRequest, ctx: Ctx<P>) => {
    try {
      const r = await fn(req, ctx);
      if (r instanceof Response) return r;
      return NextResponse.json(r ?? { ok: true });
    } catch (e) {
      if (e instanceof AppError) return NextResponse.json({ error: e.code, message: e.message, details: e.details }, { status: e.status });
      if (e instanceof ZodError) return NextResponse.json({ error: "validation", message: "Перевірте заповнені поля", details: e.issues }, { status: 400 });
      console.error(e);
      return NextResponse.json({ error: "internal", message: "Внутрішня помилка. Спробуйте ще раз" }, { status: 500 });
    }
  };
}

export const qp = (req: NextRequest, k: string) => req.nextUrl.searchParams.get(k) ?? undefined;
export const qDate = (req: NextRequest, k: string) => { const v = qp(req, k); return v ? new Date(v) : undefined; };
export const uuid = z.string().uuid();
