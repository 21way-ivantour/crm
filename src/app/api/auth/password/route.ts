import type { NextRequest } from "next/server";
import { z } from "zod";
import { changeOwnPassword } from "../../../../domain/auth";
import { body, currentUser, handle, SESSION_COOKIE } from "../../../../server/http";

export const POST = handle(async (req: NextRequest) => {
  const u = await currentUser(req);
  const b = await body(req, z.object({ current: z.string().max(200), next: z.string().max(200) }));
  await changeOwnPassword(u.id, b.current, b.next, req.cookies.get(SESSION_COOKIE)?.value);
  return { ok: true };
});
