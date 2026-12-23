import type { NextRequest } from "next/server";
import { db } from "../../../../db/client";
import { assertClientAccess } from "../../../../domain/access";
import { deleteDocument, documentFile, documentInfo } from "../../../../domain/documents";
import { forbidden } from "../../../../lib/errors";
import { fileResponse } from "../../../../lib/files";
import { canSee } from "../../../../lib/permissions";
import { actorOf, handle, requireUser, uuid, type Ctx } from "../../../../server/http";

/** Файл документа клієнта - лише для користувачів CRM; скан паспорта - з правом «Паспорти» */
export const GET = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "clients", "view");
  const id = uuid.parse((await ctx.params).id);
  const d = await documentInfo(db, id);
  await assertClientAccess(db, u, d.clientId);
  if (d.category === "Паспорт" && !canSee(u.permissions, "passport")) throw forbidden();
  const f = await documentFile(db, id);
  return fileResponse(f.data, f.mime, { name: f.name ?? "document" });
});

export const DELETE = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "clients", "edit");
  const id = uuid.parse((await ctx.params).id);
  const d = await documentInfo(db, id);
  await assertClientAccess(db, u, d.clientId);
  if (d.category === "Паспорт" && !canSee(u.permissions, "passport")) throw forbidden();
  return deleteDocument(db, actorOf(u, req), id);
});
