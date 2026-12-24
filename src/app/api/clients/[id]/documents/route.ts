import type { NextRequest } from "next/server";
import { db } from "../../../../../db/client";
import { assertClientAccess } from "../../../../../domain/access";
import { addDocuments, formFiles, listDocuments } from "../../../../../domain/documents";
import { AppError } from "../../../../../lib/errors";
import { canSee } from "../../../../../lib/permissions";
import { actorOf, handle, requireUser, uuid, type Ctx } from "../../../../../server/http";

/** Документи клієнта (запис 101). Скани паспорта видно лише з правом «Паспорти» */
export const GET = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "clients", "view");
  const list = await listDocuments(db, await assertClientAccess(db, u, (await ctx.params).id));
  const passport = canSee(u.permissions, "passport");
  return list.map((d) => (d.category === "Паспорт" && !passport ? { ...d, url: null, fileName: "Паспорт (немає доступу)" } : d));
});

/** multipart: category, dealId, files */
export const POST = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "clients", "edit");
  const clientId = await assertClientAccess(db, u, (await ctx.params).id);
  const fd = await req.formData();
  const category = String(fd.get("category") ?? "Інше").slice(0, 40);
  if (category === "Паспорт" && !canSee(u.permissions, "passport")) throw new AppError("forbidden", "Немає права на паспортні дані", 403);
  const dealRaw = String(fd.get("dealId") ?? "");
  const dealId = dealRaw && uuid.safeParse(dealRaw).success ? dealRaw : null;
  const files = await formFiles(fd);
  return db.transaction((tx) => addDocuments(tx, actorOf(u, req), clientId, { category, dealId, files }));
});
