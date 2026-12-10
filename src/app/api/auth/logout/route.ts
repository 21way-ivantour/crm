import { NextResponse, type NextRequest } from "next/server";
import { logout } from "../../../../domain/auth";
import { handle, SESSION_COOKIE } from "../../../../server/http";

export const POST = handle(async (req: NextRequest) => {
  const t = req.cookies.get(SESSION_COOKIE)?.value;
  if (t) await logout(t);
  const res = NextResponse.json({ ok: true });
  res.cookies.delete(SESSION_COOKIE);
  return res;
});
