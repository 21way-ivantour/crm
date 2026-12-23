import type { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db, schema } from "../../../../../db/client";
import { notFound } from "../../../../../lib/errors";
import { fileResponse } from "../../../../../lib/files";
import { storage } from "../../../../../lib/storage";
import { handle, requireUser, type Ctx } from "../../../../../server/http";

/** Аватарка працівника для будь-якого користувача CRM (список угод, переписка, меню) */
export const GET = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  await requireUser(req);
  const u = await db.query.users.findFirst({ where: eq(schema.users.id, (await ctx.params).id) });
  if (!u?.avatarKey) throw notFound("Аватарку");
  const data = await storage().get(u.avatarKey);
  return fileResponse(data, u.avatarMime ?? "image/jpeg", { cache: "private, max-age=300" });
});
