import type { NextRequest } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { db, schema } from "../../../../db/client";
import { audit } from "../../../../domain/audit";
import { actorOf, body, handle, requireUser, type Ctx } from "../../../../server/http";

/** Перейменувати канал (наприклад, «Instagram @ivantour.blog»), вимкнути або вказати менеджера-власника (Telegram) */
export const PATCH = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "settings", "edit");
  const b = await body(req, z.object({ name: z.string().min(1).optional(), isActive: z.boolean().optional(), ownerUserId: z.string().uuid().nullable().optional() }));
  const id = (await ctx.params).id;
  await db.update(schema.channelAccounts).set(b).where(eq(schema.channelAccounts.id, id));
  await audit(db, actorOf(u, req), "channel.updated", "channel", id, b);
  return { ok: true };
});
