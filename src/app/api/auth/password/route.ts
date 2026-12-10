import type { NextRequest } from "next/server";
import { z } from "zod";
import { changeOwnPassword } from "../../../../domain/auth";
import { body, currentUser, handle } from "../../../../server/http";

export const POST = handle(async (req: NextRequest) => {
  const u = await currentUser(req);
  const b = await body(req, z.object({ current: z.string(), next: z.string() }));
  await changeOwnPassword(u.id, b.current, b.next);
  return { ok: true };
});
