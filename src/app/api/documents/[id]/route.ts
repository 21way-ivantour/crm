import type { NextRequest } from "next/server";
import { db } from "../../../../db/client";
import { deleteDocument, documentFile } from "../../../../domain/documents";
import { forbidden } from "../../../../lib/errors";
import { canSee } from "../../../../lib/permissions";
import { actorOf, handle, requireUser, uuid, type Ctx } from "../../../../server/http";

/** Файл документа клієнта - лише для користувачів CRM; скан паспорта - з правом «Паспорти» */
export const GET = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "clients", "view");
  const f = await documentFile(db, uuid.parse((await ctx.params).id));
  if (f.category === "Паспорт" && !canSee(u.permissions, "passport")) throw forbidden();
  return new Response(new Uint8Array(f.data), { headers: {
    "Content-Type": f.mime, "Cache-Control": "private, max-age=3600",
    "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(f.name ?? "document")}`,
  } });
});

export const DELETE = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "clients", "edit");
  return deleteDocument(db, actorOf(u, req), uuid.parse((await ctx.params).id));
});
