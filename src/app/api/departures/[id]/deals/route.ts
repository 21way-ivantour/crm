import type { NextRequest } from "next/server";
import { and, desc, eq, isNull } from "drizzle-orm";
import { db, schema } from "../../../../../db/client";
import { scopeConds } from "../../../../../domain/deals";
import { handle, requireUser, uuid, type Ctx } from "../../../../../server/http";

/** Угоди (клієнти), привʼязані до виїзду. Броні зʼявляться з модулем бронювань */
export const GET = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "departures", "view");
  const id = uuid.parse((await ctx.params).id);
  return db.select({
    deal: { id: schema.deals.id, clientId: schema.deals.clientId, status: schema.deals.status, amountEur: schema.deals.amountEur, responsibleUserId: schema.deals.responsibleUserId, createdAt: schema.deals.createdAt },
    clientName: schema.clients.displayName, stageName: schema.stages.name, stageColor: schema.stages.color,
  }).from(schema.deals)
    .innerJoin(schema.clients, eq(schema.clients.id, schema.deals.clientId))
    .innerJoin(schema.stages, eq(schema.stages.id, schema.deals.stageId))
    .where(and(eq(schema.deals.departureId, id), isNull(schema.deals.deletedAt), isNull(schema.clients.excludedAt), ...(await scopeConds(db, u))))
    .orderBy(desc(schema.deals.status), desc(schema.deals.createdAt));
});
