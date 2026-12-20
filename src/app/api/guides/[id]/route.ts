import type { NextRequest } from "next/server";
import { db } from "../../../../db/client";
import { audit } from "../../../../domain/audit";
import { deleteGuide, updateGuide } from "../../../../domain/guides";
import { storage } from "../../../../lib/storage";
import { actorOf, handle, requireUser, type Ctx } from "../../../../server/http";
import { guideFile, str } from "../_file";

/** Змінити гайд (форма): країна, назва, кодові слова, напрямок, акаунт, новий PDF - посилання лишається тим самим */
export const POST = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "settings", "edit");
  const { id } = await ctx.params;
  const fd = await req.formData().catch(() => null);
  const { guide, oldKey } = await updateGuide(db, id, {
    country: str(fd, "country") ?? undefined, title: str(fd, "title"), directionId: str(fd, "directionId"),
    channelAccountId: str(fd, "channelAccountId"), keywords: str(fd, "keywords"), file: await guideFile(fd),
  });
  if (oldKey) await storage().remove(oldKey);
  await audit(db, actorOf(u, req), "guide.updated", "guide", id);
  return guide;
});

export const DELETE = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "settings", "edit");
  const { id } = await ctx.params;
  await deleteGuide(db, id);
  await audit(db, actorOf(u, req), "guide.deleted", "guide", id);
  return { ok: true };
});
