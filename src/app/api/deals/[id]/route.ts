import type { NextRequest } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { db, schema } from "../../../../db/client";
import { assertDealAccess } from "../../../../domain/access";
import { withAdNames } from "../../../../domain/clients";
import { updateDeal } from "../../../../domain/deals";
import { notFound } from "../../../../lib/errors";
import { actorOf, body, handle, requireUser, type Ctx } from "../../../../server/http";

export const GET = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "deals", "view");
  const d = await db.query.deals.findFirst({ where: eq(schema.deals.id, await assertDealAccess(db, u, (await ctx.params).id)) });
  if (!d || d.deletedAt) throw notFound("Угоду");
  const touchpoints = await withAdNames(db, await db.select().from(schema.touchpoints).where(eq(schema.touchpoints.dealId, d.id)));
  const tags = await db.select({ code: schema.tags.code, name: schema.tags.name }).from(schema.dealTags)
    .innerJoin(schema.tags, eq(schema.tags.id, schema.dealTags.tagId)).where(eq(schema.dealTags.dealId, d.id));
  return { deal: d, touchpoints, tags };
});

const fields = z.object({
  title: z.string().min(1).optional(), responsibleUserId: z.string().uuid().nullish(),
  amountEur: z.string().regex(/^\d+(\.\d{1,2})?$/).nullish(), directionId: z.string().uuid().nullish(), departureId: z.string().uuid().nullish(),
  customFields: z.record(z.string(), z.unknown()).optional(), lostReason: z.string().max(300).nullish(),
  peopleCount: z.number().int().min(1).max(50).nullish(),
});

export const PATCH = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "deals", "edit");
  const b = await body(req, z.object({ patch: fields, expected: fields.partial().optional() }));
  const id = await assertDealAccess(db, u, (await ctx.params).id);
  return db.transaction((tx) => updateDeal(tx, actorOf(u, req), id, b.patch, b.expected));
});
