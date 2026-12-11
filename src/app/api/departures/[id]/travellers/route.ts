import type { NextRequest } from "next/server";
import { db } from "../../../../../db/client";
import { departureTravellers } from "../../../../../domain/members";
import { canSee } from "../../../../../lib/permissions";
import { handle, requireUser, type Ctx } from "../../../../../server/http";

/** Усі туристи виїзду з усіма полями (як аркуш «Бронювання») */
export const GET = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "departures", "view");
  return departureTravellers(db, (await ctx.params).id, { passport: canSee(u.permissions, "passport"), contacts: canSee(u.permissions, "contacts") });
});
