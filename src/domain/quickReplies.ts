/**
 * Швидкі відповіді (записи 120, 133): заготовлені тексти за напрямками. Спільні веде керівник відділу продажу (право «Спільні швидкі відповіді»),
 * свої - кожен менеджер. CRM нічого не надсилає сама: текст вставляють у повідомлення або копіюють.
 */
import { and, asc, eq, isNull, or, sql } from "drizzle-orm";
import { schema, type Executor } from "../db/client";
import { forbidden, notFound } from "../lib/errors";
import { canExtra, type Permissions } from "../lib/permissions";
import { callName, money, seatsText, tourDates } from "../lib/quickFill";
import { audit, type Actor } from "./audit";

type User = { id: string; permissions: Permissions };
export type QuickReply = { id: string; title: string; text: string; directionId: string | null; direction: string | null; shared: boolean; canEdit: boolean };
export type QuickDeparture = { id: string; title: string; directionId: string | null; free: number | null; values: { напрямок: string | null; дати: string | null; ціна: string | null; аванс: string | null; місця: string | null } };
export type QuickData = { items: QuickReply[]; name: string | null; directionId: string | null; departureId: string | null; departures: QuickDeparture[] };

/** Усе для панелі над полем вводу: тексти, доступні людині, і живі дані найближчих заїздів */
export async function quickReplies(ex: Executor, user: User, about: { clientId?: string; dealId?: string }): Promise<QuickData> {
  const q = schema.quickReplies;
  const shared = canExtra(user.permissions, "quick_replies");
  const items = (await ex.select({ q, direction: schema.directions.name }).from(q).leftJoin(schema.directions, eq(schema.directions.id, q.directionId))
    .where(or(isNull(q.ownerUserId), eq(q.ownerUserId, user.id))).orderBy(asc(q.createdAt)))
    .map((r) => ({ id: r.q.id, title: r.q.title, text: r.q.text, directionId: r.q.directionId, direction: r.direction, shared: r.q.ownerUserId == null, canEdit: r.q.ownerUserId === user.id || (r.q.ownerUserId == null && shared) }));
  const client = about.clientId ? await ex.query.clients.findFirst({ where: eq(schema.clients.id, about.clientId), columns: { firstName: true, displayName: true } }) : null;
  const deal = about.dealId ? await ex.query.deals.findFirst({ where: eq(schema.deals.id, about.dealId), columns: { clientId: true, directionId: true, departureId: true } }) : null;
  const own = deal && deal.clientId === about.clientId ? deal : null;
  const deps = await ex.execute(sql`select d.id, d.title, d.direction_id as "directionId", dir.name as direction, d.start_date::text as start, d.end_date::text as "end", d.price_eur as price, d.advance_eur as advance,
      d.seat_limit - coalesce((select sum(b.seats) from bookings b where b.departure_id = d.id and b.status <> 'Відміна'), 0)::int as free
    from departures d left join directions dir on dir.id = d.direction_id
    where d.start_date > current_date and coalesce(d.status, '') !~* 'скасов|закрит' order by d.start_date`) as unknown as
    { id: string; title: string; directionId: string | null; direction: string | null; start: string; end: string | null; price: string | null; advance: string | null; free: number | null }[];
  return {
    items, name: client ? callName(client.firstName, client.displayName) : null, directionId: own?.directionId ?? null, departureId: own?.departureId ?? null,
    departures: deps.map((d) => ({
      id: d.id, title: d.title, directionId: d.directionId, free: d.free,
      values: { "напрямок": d.direction ?? d.title, "дати": tourDates(d.start, d.end), "ціна": money(d.price), "аванс": money(d.advance), "місця": seatsText(d.free) },
    })),
  };
}

export type QuickInput = { title: string; text: string; directionId: string | null; shared: boolean };

/** Створити або змінити. Спільний текст (і перетворення свого на спільний) - лише з правом «Спільні швидкі відповіді» */
export async function saveQuickReply(ex: Executor, user: User, actor: Actor, id: string | null, input: QuickInput) {
  const boss = canExtra(user.permissions, "quick_replies");
  if (input.shared && !boss) throw forbidden();
  const set = { title: input.title.trim(), text: input.text.trim(), directionId: input.directionId, ownerUserId: input.shared ? null : user.id };
  if (!id) {
    const [r] = await ex.insert(schema.quickReplies).values({ ...set, createdByUserId: user.id }).returning();
    await audit(ex, actor, "quick_reply.create", "quick_reply", r!.id, { shared: input.shared });
    return r!;
  }
  await assertOwn(ex, user, id);
  const [r] = await ex.update(schema.quickReplies).set({ ...set, updatedAt: new Date() }).where(eq(schema.quickReplies.id, id)).returning();
  await audit(ex, actor, "quick_reply.update", "quick_reply", id, { shared: input.shared });
  return r!;
}

export async function deleteQuickReply(ex: Executor, user: User, actor: Actor, id: string) {
  const r = await assertOwn(ex, user, id);
  await ex.delete(schema.quickReplies).where(eq(schema.quickReplies.id, id));
  await audit(ex, actor, "quick_reply.delete", "quick_reply", id, { title: r.title, text: r.text });
  return { ok: true };
}

async function assertOwn(ex: Executor, user: User, id: string) {
  const r = await ex.query.quickReplies.findFirst({ where: and(eq(schema.quickReplies.id, id)) });
  if (!r) throw notFound("Швидку відповідь");
  if (r.ownerUserId === null ? !canExtra(user.permissions, "quick_replies") : r.ownerUserId !== user.id) throw forbidden();
  return r;
}
