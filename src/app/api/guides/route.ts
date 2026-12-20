import type { NextRequest } from "next/server";
import { db } from "../../../db/client";
import { audit } from "../../../domain/audit";
import { createGuide, listGuides } from "../../../domain/guides";
import { AppError } from "../../../lib/errors";
import { ensureWebhookSecrets, getSecret } from "../../../lib/settings";
import { actorOf, handle, requireUser } from "../../../server/http";
import { guideFile, str } from "./_file";

/** Гайди (записи 108, 113): список з посиланнями і лічильниками, адреса для ManyChat */
export const GET = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "settings", "view");
  await ensureWebhookSecrets(u.id);
  const base = (process.env.APP_URL || req.nextUrl.origin).replace(/\/$/, "");
  const secret = encodeURIComponent((await getSecret("MANYCHAT_WEBHOOK_SECRET")) ?? "");
  return { base, hook: `${base}/api/hooks/manychat?secret=${secret}`, guides: await listGuides(db) };
});

/** Новий гайд: форма з полями country, title, keywords (через кому), directionId, channelAccountId і файлом file (PDF) */
export const POST = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "settings", "edit");
  const fd = await req.formData().catch(() => null);
  const country = str(fd, "country");
  if (!country) throw new AppError("empty", "Вкажіть країну");
  const file = await guideFile(fd);
  if (!file) throw new AppError("empty", "Додайте PDF гайду");
  const g = await createGuide(db, { country, slug: str(fd, "slug"), title: str(fd, "title"), directionId: str(fd, "directionId"), channelAccountId: str(fd, "channelAccountId"), keywords: str(fd, "keywords"), file });
  await audit(db, actorOf(u, req), "guide.created", "guide", g.id, { country });
  return g;
});
