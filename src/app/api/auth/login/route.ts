import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { login, SESSION_DAYS } from "../../../../domain/auth";
import { body, handle, ipOf, SESSION_COOKIE } from "../../../../server/http";

export const POST = handle(async (req: NextRequest) => {
  const b = await body(req, z.object({ login: z.string().min(1).max(80), password: z.string().min(1).max(200) }));
  const r = await login(b.login, b.password, { ip: ipOf(req) ?? undefined, userAgent: req.headers.get("user-agent") ?? undefined });
  const res = NextResponse.json({ ok: true, mustChangePassword: r.mustChangePassword });
  res.cookies.set(SESSION_COOKIE, r.token, {
    httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: SESSION_DAYS * 86400,
  });
  return res;
});
