import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../../../db/client";
import { assertDealAccess } from "../../../../../domain/access";
import { addMember, dealMembers } from "../../../../../domain/members";
import { canSee } from "../../../../../lib/permissions";
import { actorOf, body, handle, requireUser, type Ctx } from "../../../../../server/http";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const money = z.string().regex(/^\d+(\.\d{1,2})?$/, "Сума у форматі 1590 або 1590.50");

/** Учасники поїздки в угоді */
export const GET = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "deals", "view");
  return dealMembers(db, await assertDealAccess(db, u, (await ctx.params).id), { passport: canSee(u.permissions, "passport"), contacts: canSee(u.permissions, "contacts") });
});

export const POST = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "bookings", "create");
  const b = await body(req, z.object({
    clientId: z.string().uuid().nullish(), name: z.string().max(200).nullish(), phone: z.string().max(40).nullish(), birthDate: day.nullish(),
    role: z.string().max(40).nullish(), payerBookingId: z.string().uuid().nullish(), priceEur: money.nullish(), contractNo: z.string().max(40).nullish(), account: z.string().max(120).nullish(),
  }));
  const id = await assertDealAccess(db, u, (await ctx.params).id);
  return db.transaction((tx) => addMember(tx, actorOf(u, req), id, b));
});
