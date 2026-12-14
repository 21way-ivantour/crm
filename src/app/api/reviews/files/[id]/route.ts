import type { NextRequest } from "next/server";
import { db } from "../../../../../db/client";
import { reviewFile } from "../../../../../domain/reviews";
import { handle, requireUser, uuid, type Ctx } from "../../../../../server/http";

/** Скриншот відгуку - лише для користувачів CRM з доступом до клієнтів */
export const GET = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  await requireUser(req, "clients", "view");
  const f = await reviewFile(db, uuid.parse((await ctx.params).id));
  return new Response(new Uint8Array(f.data), { headers: {
    "Content-Type": f.mime, "Cache-Control": "private, max-age=86400",
    "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(f.name ?? "review.png")}`,
  } });
});
