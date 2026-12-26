import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../../../../db/client";
import { assertClientAccess } from "../../../../../../domain/access";
import { documentFromChat } from "../../../../../../domain/documents";
import { AppError } from "../../../../../../lib/errors";
import { canSee } from "../../../../../../lib/permissions";
import { actorOf, body, handle, requireUser, uuid, type Ctx } from "../../../../../../server/http";

/** «У документи» (запис 151): фото або файл з переписки зберігається в документах клієнта */
export const POST = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "clients", "edit");
  const b = await body(req, z.object({ attachmentId: uuid, category: z.string().min(1).max(40), dealId: uuid.nullish() }));
  const clientId = await assertClientAccess(db, u, (await ctx.params).id);
  if (b.category === "Паспорт" && !canSee(u.permissions, "passport")) throw new AppError("forbidden", "Немає права на паспортні дані", 403);
  return documentFromChat(u, actorOf(u, req), clientId, { attachmentId: b.attachmentId, category: b.category, dealId: b.dealId ?? null });
});
