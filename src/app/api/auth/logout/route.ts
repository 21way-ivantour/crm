import { NextResponse, type NextRequest } from "next/server";
import { logout } from "../../../../domain/auth";
import { handle, ipOf, SESSION_COOKIE } from "../../../../server/http";

export const POST = handle(async (req: NextRequest) => {
  const t = req.cookies.get(SESSION_COOKIE)?.value;
  if (t) await logout(t, { ip: ipOf(req) ?? undefined, userAgent: req.headers.get("user-agent") ?? undefined });
  const res = NextResponse.json({ ok: true });
  res.cookies.delete(SESSION_COOKIE);
  return res;
});
