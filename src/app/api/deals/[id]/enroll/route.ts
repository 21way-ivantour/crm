import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../../../db/client";
import { assertDealAccess } from "../../../../../domain/access";
import { enrollDeal } from "../../../../../domain/enroll";
import { canSee } from "../../../../../lib/permissions";
import { actorOf, body, handle, requireUser, uuid, type Ctx } from "../../../../../server/http";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Дата у форматі РРРР-ММ-ДД");
const money = z.string().regex(/^\d+(\.\d{1,2})?$/, "Сума у форматі 1590 або 1590.50");
const part = z.object({ amount: z.number().nonnegative().nullish(), due: day.nullish() }).nullish();
const txt = (n: number) => z.string().max(n).nullish();

/** «Внести дані клієнта й оплату» (запис 97): дані людини, паспорт, план оплат, аванс → «Продукт / Оплата» */
export const POST = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "bookings", "create");
  const b = await body(req, z.object({
    departureId: uuid,
    firstName: txt(100), lastName: txt(100), birthDate: day.nullish(), phone: txt(40), country: txt(80),
    passport: z.object({ fullNameLatin: txt(200), series: txt(20), number: txt(40), validUntil: txt(10), issuedAt: txt(10), issuedBy: txt(200), nationality: txt(80) })
      .transform((p) => Object.fromEntries(Object.entries(p).filter(([, v]) => typeof v === "string" && v.trim()))).nullish(),
    priceEur: money.nullish(),
    plan: z.object({ advance: part, second: part, final: part }).nullish(),
    advance: z.object({ amountEur: money, paidAt: day, account: txt(120) }).nullish(),
    contractNo: txt(40),
  }));
  const id = await assertDealAccess(db, u, (await ctx.params).id);
  return db.transaction((tx) => enrollDeal(tx, actorOf(u, req), id, b as Parameters<typeof enrollDeal>[3], { passport: canSee(u.permissions, "passport") }));
});
