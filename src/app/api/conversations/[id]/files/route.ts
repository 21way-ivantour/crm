import type { NextRequest } from "next/server";
import { db } from "../../../../../db/client";
import { assertConversationAccess } from "../../../../../domain/access";
import { sendFileNow } from "../../../../../domain/outbound";
import { AppError } from "../../../../../lib/errors";
import { handle, requireUser, uuid, type Ctx } from "../../../../../server/http";

const MAX = 20 * 1024 * 1024;

/** Файл клієнту (запис 64): multipart file + caption + idempotencyKey. Файл не зберігається в CRM */
export const POST = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "chats", "create");
  const conv = await assertConversationAccess(db, u, (await ctx.params).id);
  const fd = await req.formData();
  const f = fd.get("file");
  if (!(f instanceof File) || !f.size) throw new AppError("bad_request", "Оберіть файл");
  if (f.size > MAX) throw new AppError("too_large", "Файл завеликий (до 20 МБ)");
  const caption = String(fd.get("caption") ?? "").trim().slice(0, 1000) || null;
  const key = String(fd.get("idempotencyKey") ?? "").slice(0, 100) || crypto.randomUUID();
  const reply = uuid.safeParse(String(fd.get("replyTo") ?? ""));
  const data = Buffer.from(await f.arrayBuffer());
  return sendFileNow(u, conv.id, { data, name: f.name || "файл", type: f.type || "application/octet-stream" }, caption, key, reply.success ? reply.data : null);
});
