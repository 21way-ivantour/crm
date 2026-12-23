import type { NextRequest } from "next/server";
import { db } from "../../../../../db/client";
import { assertClientAccess } from "../../../../../domain/access";
import { AppError } from "../../../../../lib/errors";
import { addReview, listReviews, REVIEW_MAX_FILE, type ReviewFileIn } from "../../../../../domain/reviews";
import { actorOf, handle, requireUser, uuid, type Ctx } from "../../../../../server/http";

export const GET = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "clients", "view");
  return listReviews(db, await assertClientAccess(db, u, (await ctx.params).id));
});

/** Новий відгук (запис 91): multipart - text, dealId, files (скриншоти) */
export const POST = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "clients", "edit");
  const clientId = await assertClientAccess(db, u, (await ctx.params).id);
  const fd = await req.formData();
  const text = String(fd.get("text") ?? "").slice(0, 10000);
  const dealRaw = String(fd.get("dealId") ?? "");
  const dealId = dealRaw && uuid.safeParse(dealRaw).success ? dealRaw : null;
  const files: ReviewFileIn[] = [];
  for (const f of fd.getAll("files")) {
    if (!(f instanceof File) || !f.size) continue;
    if (f.size > REVIEW_MAX_FILE) throw new AppError("too_large", `«${f.name}» завеликий (до 15 МБ)`);
    files.push({ data: Buffer.from(await f.arrayBuffer()), name: f.name || "скриншот.png", type: f.type || "application/octet-stream" });
  }
  return db.transaction((tx) => addReview(tx, actorOf(u, req), clientId, { text, dealId, files }));
});
