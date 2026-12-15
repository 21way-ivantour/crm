/**
 * «Внести дані клієнта й оплату» (запис 97). Лід не має паспорта, учасників і оплат - вони з'являються,
 * коли людина готова їхати: менеджер заповнює одну форму в угоді, і CRM:
 * - ставить виїзд угоди, оновлює ім'я, прізвище, дату народження, телефон, країну;
 * - зберігає паспорт (зашифровано, лише з правом «Паспорти»);
 * - створює або оновлює бронь клієнта на виїзд з планом оплат (аванс, 2-й платіж, фінал - як у таблиці);
 * - вносить отриманий аванс (якщо вказано) - людина стає клієнтом;
 * - переносить угоду у «Продукт / Оплата», бронь рахується у виїзді.
 */
import { and, eq, isNull, ne } from "drizzle-orm";
import { schema, type Executor } from "../db/client";
import type { BookingPlan } from "../db/schema";
import { normalizePhone } from "../lib/contacts";
import { AppError, notFound } from "../lib/errors";
import { audit, type Actor } from "./audit";
import { addContact } from "./clients";
import { addPayment, recomputeBooking } from "./bookings";
import { addMember } from "./members";
import { moveDealToPipeline } from "./deals";
import { PIPELINES, PRODUCT_STAGE, stageId } from "./refs";
import { readPassport, savePassport, type Passport } from "./workspace";

export type EnrollInput = {
  departureId: string;
  firstName?: string | null; lastName?: string | null; birthDate?: string | null; phone?: string | null; country?: string | null;
  passport?: Passport | null;
  priceEur?: string | null;
  plan?: BookingPlan | null;
  advance?: { amountEur: string; paidAt: string; account?: string | null } | null;
  contractNo?: string | null;
};

export async function enrollDeal(ex: Executor, actor: Actor, dealId: string, input: EnrollInput, opts: { passport: boolean }) {
  const deal = await ex.query.deals.findFirst({ where: and(eq(schema.deals.id, dealId), isNull(schema.deals.deletedAt)) });
  if (!deal) throw notFound("Угоду");
  if (deal.status !== "open") throw new AppError("deal_closed", "Угода закрита. Відкрийте її знову, щоб внести дані");
  const dep = await ex.query.departures.findFirst({ where: eq(schema.departures.id, input.departureId) });
  if (!dep) throw notFound("Виїзд");

  // Дані людини
  const c = await ex.query.clients.findFirst({ where: eq(schema.clients.id, deal.clientId) });
  if (!c) throw notFound("Клієнта");
  const phone = input.phone ? normalizePhone(input.phone) : null;
  if (input.phone && !phone) throw new AppError("bad_phone", "Невірний формат телефону");
  const set: Record<string, unknown> = {};
  if (input.firstName?.trim()) set.firstName = input.firstName.trim();
  if (input.lastName?.trim()) set.lastName = input.lastName.trim();
  if (input.birthDate) set.birthDate = input.birthDate;
  if (input.country?.trim()) set.country = input.country.trim();
  if (phone) set.primaryPhone = phone;
  if (Object.keys(set).length) await ex.update(schema.clients).set({ ...set, updatedAt: new Date() }).where(eq(schema.clients.id, c.id));
  if (phone) await addContact(ex, c.id, "phone", phone, "manual");
  if (input.passport && Object.values(input.passport).some((v) => typeof v === "string" && v.trim())) {
    if (!opts.passport) throw new AppError("forbidden", "Немає права на паспортні дані", 403);
    await savePassport(ex, actor, c.id, { ...(readPassport(c.customFields) ?? {}), ...input.passport });
  }

  // Виїзд угоди і бронь самого клієнта на нього
  await ex.update(schema.deals).set({ departureId: dep.id, directionId: deal.directionId ?? dep.directionId, updatedAt: new Date() }).where(eq(schema.deals.id, dealId));
  let booking = await ex.query.bookings.findFirst({
    where: and(eq(schema.bookings.dealId, dealId), eq(schema.bookings.clientId, c.id), ne(schema.bookings.status, "Відміна")),
  });
  if (!booking) {
    const b = await addMember(ex, actor, dealId, { clientId: c.id, role: "Сам", priceEur: input.priceEur ?? null, contractNo: input.contractNo ?? null });
    booking = (await ex.query.bookings.findFirst({ where: eq(schema.bookings.id, b.id) }))!;
  }
  const plan = cleanPlan(input.plan);
  await ex.update(schema.bookings).set({
    departureId: dep.id,
    ...(input.priceEur ? { priceEur: input.priceEur } : {}),
    ...(plan ? { plan, dueDate: plan.final?.due ?? plan.second?.due ?? plan.advance?.due ?? booking.dueDate } : {}),
    ...(input.contractNo?.trim() ? { contractNo: input.contractNo.trim() } : {}),
    updatedAt: new Date(),
  }).where(eq(schema.bookings.id, booking.id));
  if (input.priceEur) await ex.update(schema.deals).set({ amountEur: input.priceEur }).where(eq(schema.deals.id, dealId));

  // Аванс: перша оплата робить людину клієнтом і сама переносить угоду у «Продукт»
  if (input.advance && Number(input.advance.amountEur) > 0) {
    await addPayment(ex, actor, booking.id, { paidAt: input.advance.paidAt, amountEur: input.advance.amountEur, type: "Аванс", account: input.advance.account ?? null });
  } else {
    await recomputeBooking(ex, booking.id);
  }
  const fresh = await ex.query.deals.findFirst({ where: eq(schema.deals.id, dealId) });
  const productPid = (await ex.query.pipelines.findFirst({ where: eq(schema.pipelines.code, PIPELINES.product) }))?.id;
  if (fresh && fresh.pipelineId !== productPid && fresh.status === "open") {
    await moveDealToPipeline(ex, actor, dealId, await stageId(ex, PIPELINES.product, PRODUCT_STAGE.booking), { reason: "enrolled" });
  }
  await audit(ex, actor, "deal.enroll", "deal", dealId, { departureId: dep.id, bookingId: booking.id, advance: !!input.advance });
  return { bookingId: booking.id, dealId };
}

function cleanPlan(p: BookingPlan | null | undefined): BookingPlan | null {
  if (!p) return null;
  const out: BookingPlan = {};
  for (const k of ["advance", "second", "final"] as const) {
    const v = p[k];
    const amount = v?.amount != null && Number(v.amount) > 0 ? Number(v.amount) : null;
    const due = v?.due || null;
    if (amount || due) out[k] = { amount, due };
  }
  return Object.keys(out).length ? out : null;
}
