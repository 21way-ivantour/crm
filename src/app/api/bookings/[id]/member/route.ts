import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../../../db/client";
import { assertBookingAccess } from "../../../../../domain/access";
import { saveMember } from "../../../../../domain/members";
import { forbidden } from "../../../../../lib/errors";
import { canSee } from "../../../../../lib/permissions";
import { actorOf, body, handle, requireUser, type Ctx } from "../../../../../server/http";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const money = z.string().regex(/^\d+(\.\d{1,2})?$/, "Сума у форматі 1590 або 1590.50");
const t = (n = 500) => z.string().max(n).nullish();
const part = z.object({ amount: z.number().nullish(), due: day.nullish() }).optional();

/** Картка учасника: людина, паспорт, бронь (договір, оплати, віза) - зберігається одним запитом */
export const PUT = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "bookings", "edit");
  const b = await body(req, z.object({
    client: z.object({ displayName: z.string().max(200).optional(), birthDate: day.nullish().or(z.literal("")), phone: t(40), telegram: t(80), instagram: t(200) }).optional(),
    passport: z.object({ fullNameLatin: t(200), series: t(20), number: t(40), issuedAt: t(20), validUntil: t(20), issuedBy: t(200), nationality: t(80) }).nullable().optional(),
    booking: z.object({
      role: t(40), account: t(120), paymentScheme: t(120), plan: z.object({ advance: part, second: part, final: part }).nullish(),
      priceEur: money.nullish(), dueDate: day.nullish(), contractNo: t(40), contractDate: day.nullish(), contractUrl: t(500), payerBookingId: z.string().uuid().nullish(),
      seats: z.number().int().min(1).max(20).optional(),
      visaSubmitted: t(40), visaSubmittedAt: day.nullish(), visaReceived: z.boolean().optional(), visaReceivedAt: day.nullish(),
      extraDays: t(500), accommodation: t(500), flyFrom: t(200), route: t(2000), payMethod: t(500), comment: t(2000), contractChanges: t(4000),
    }).optional(),
  }));
  const pass = canSee(u.permissions, "passport");
  if (b.passport !== undefined && !pass) throw forbidden();
  if (b.client && (b.client.phone !== undefined || b.client.telegram !== undefined || b.client.instagram !== undefined) && !canSee(u.permissions, "contacts")) throw forbidden();
  const clean = b.passport ? Object.fromEntries(Object.entries(b.passport).map(([k, v]) => [k, v ?? ""])) : b.passport;
  const client = b.client ? { ...b.client, birthDate: b.client.birthDate || null } : undefined;
  const id = await assertBookingAccess(db, u, (await ctx.params).id);
  return db.transaction((tx) => saveMember(tx, actorOf(u, req), id, { client, passport: clean as never, booking: b.booking }, { passport: pass }));
});
