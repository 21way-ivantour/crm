import type { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db, schema } from "../../../../../../db/client";
import { audit } from "../../../../../../domain/audit";
import { AppError, notFound } from "../../../../../../lib/errors";
import { storage } from "../../../../../../lib/storage";
import { actorOf, handle, requireUser, type Ctx } from "../../../../../../server/http";

const MAX = 3 * 1024 * 1024;

/** Аватарка працівника (запис 116): завантажує адміністратор, JPG/PNG/WebP до 3 МБ */
export const POST = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "users", "edit");
  const { id } = await ctx.params;
  const target = await db.query.users.findFirst({ where: eq(schema.users.id, id) });
  if (!target) throw notFound("Користувача");
  const fd = await req.formData().catch(() => null);
  const f = fd?.get("file");
  if (!f || typeof f === "string") throw new AppError("empty", "Оберіть фото");
  if (!/^image\/(png|jpe?g|webp)$/i.test(f.type)) throw new AppError("bad_type", "Можна JPG, PNG або WebP");
  if (f.size > MAX) throw new AppError("too_large", "Фото завелике (до 3 МБ)");
  const data = Buffer.from(await f.arrayBuffer());
  const key = await storage().put(data, { ext: f.type.split("/")[1]!.replace("jpeg", "jpg"), sensitive: false });
  await db.update(schema.users).set({ avatarKey: key, avatarMime: f.type, updatedAt: new Date() }).where(eq(schema.users.id, id));
  await audit(db, actorOf(u, req), "user.avatar", "user", id);
  return { ok: true };
});

export const DELETE = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "users", "edit");
  const { id } = await ctx.params;
  await db.update(schema.users).set({ avatarKey: null, avatarMime: null, updatedAt: new Date() }).where(eq(schema.users.id, id));
  await audit(db, actorOf(u, req), "user.avatar_removed", "user", id);
  return { ok: true };
});
