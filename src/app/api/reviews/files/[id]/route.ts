import type { NextRequest } from "next/server";
import { db } from "../../../../../db/client";
import { assertClientAccess } from "../../../../../domain/access";
import { reviewFile } from "../../../../../domain/reviews";
import { fileResponse } from "../../../../../lib/files";
import { handle, requireUser, uuid, type Ctx } from "../../../../../server/http";

/** Скриншот відгуку - лише для користувачів CRM з доступом до клієнтів */
export const GET = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "clients", "view");
  const f = await reviewFile(db, uuid.parse((await ctx.params).id), (clientId) => assertClientAccess(db, u, clientId));
  return fileResponse(f.data, f.mime, { name: f.name ?? "review.png", cache: "private, max-age=86400" });
});
