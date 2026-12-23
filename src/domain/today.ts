/**
 * «Сьогодні» (запис 133): з чого менеджеру почати день - хто чекає відповіді, хто отримав ціну або дати й замовк,
 * чий наступний крок настав, які задачі на сьогодні. Усе з полів угоди, які рахує signals.ts.
 */
import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import { schema, type Executor } from "../db/client";
import { AppError, notFound } from "../lib/errors";
import { addDays, kyivDay, kyivTime } from "../lib/kyiv";
import type { Permissions } from "../lib/permissions";
import { audit, recordFieldChanges, type Actor } from "./audit";
import { scopeConds } from "./deals";
import { refreshSignals } from "./signals";

const STEP_HOUR = 9;
export const TODAY_PAGE = 50;
type User = { id: string; permissions: Permissions };
export type TodayRow = {
  dealId: string; clientId: string; name: string; avatar: string | null; direction: string | null; departure: string | null; stage: string; stageColor: string | null;
  responsibleUserId: string | null; text: string | null; dir: "in" | "out" | null; platform: string | null; at: string | null; stepAt: string | null; stepText: string | null;
};
export type TodayTask = { id: string; title: string; dueAt: string | null; clientId: string | null; dealId: string | null; clientName: string | null; assigneeUserId: string | null };
export type TodayList<T> = { total: number; rows: T[] };
export type TodayData = { asked: TodayList<TodayRow>; offered: TodayList<TodayRow>; steps: TodayList<TodayRow>; tasks: TodayList<TodayTask> };
export type TodayKey = keyof TodayData;

const iso = (d: Date) => sql`${d.toISOString()}::timestamptz`;

/** Умови кожного списку; людина не повторюється у двох списках */
function dealSets(now: Date): Record<"asked" | "offered" | "steps", { where: SQL; order: SQL }> {
  const D = schema.deals;
  const ago = (days: number) => iso(new Date(+now - days * 86400_000));
  const endOfDay = iso(kyivTime(addDays(kyivDay(now), 1)));
  const asked = sql`${D.askedAt} >= ${ago(30)}`;
  const silent = sql`${D.nextStepAuto} and ${D.offeredAt} is not null and ${D.nextStepAt} >= ${ago(14)}`;
  return {
    // Спершу ті, хто чекає до 3 днів (хто довше - той вище), потім давніші
    asked: { where: asked, order: sql`(${D.askedAt} < ${ago(3)}), case when ${D.askedAt} >= ${ago(3)} then ${D.askedAt} end, ${D.askedAt} desc` },
    offered: { where: sql`not coalesce(${asked}, false) and ${D.nextStepAt} < ${endOfDay} and ${silent}`, order: sql`${D.offeredAt} desc` },
    steps: {
      where: sql`not coalesce(${asked}, false) and ${D.nextStepAt} < ${endOfDay} and (not ${D.nextStepAuto} or (${D.offeredAt} is null and ${D.nextStepAt} >= ${ago(7)}))`,
      order: sql`${D.nextStepAuto}, ${D.nextStepAt}`,
    },
  };
}

async function baseConds(ex: Executor, user: User, mine: boolean) {
  return [eq(schema.deals.status, "open"), isNull(schema.deals.deletedAt), isNull(schema.clients.deletedAt), isNull(schema.clients.excludedAt),
    ...(mine ? [eq(schema.deals.responsibleUserId, user.id)] : []), ...(await scopeConds(ex, user))];
}

async function dealList(ex: Executor, user: User, key: "asked" | "offered" | "steps", base: SQL[], limit: number, now: Date): Promise<TodayList<TodayRow>> {
  const set = dealSets(now)[key];
  const ch = user.permissions.channels;
  const channel = ch === "*" ? sql`` : ch.length ? sql`and cv.channel_account_id in (${sql.join(ch.map((c) => sql`${c}::uuid`), sql`, `)})` : sql`and false`;
  const what = sql`coalesce(nullif(left(m.text, 220), ''), 'Вкладення')`;
  // Хто чекає відповіді - показуємо, що саме людина написала відтоді; решта - останнє повідомлення розмови
  const words = key === "asked"
    ? sql`select string_agg(${what}, ' ' order by m.sent_at) as text, 'in' as dir, min(ca.platform::text) as platform, x.asked_at as at from messages m
        join conversations cv on cv.id = m.conversation_id ${channel} join channel_accounts ca on ca.id = cv.channel_account_id
        where m.client_id = x.client_id and m.direction = 'in' and m.sent_at >= x.asked_at and m.deleted_at is null and (m.meta->>'dupOf') is null and coalesce(m.meta->>'type', '') <> 'reaction'`
    : sql`select ${what} as text, m.direction::text as dir, ca.platform::text as platform, m.sent_at as at from messages m
        join conversations cv on cv.id = m.conversation_id ${channel} join channel_accounts ca on ca.id = cv.channel_account_id
        where m.client_id = x.client_id and m.deleted_at is null and (m.meta->>'dupOf') is null and coalesce(m.meta->>'type', '') <> 'reaction' order by m.sent_at desc limit 1`;
  const rows = await ex.execute(sql`
    with x as (
      select deals.id, deals.client_id, deals.asked_at, deals.next_step_at, deals.next_step_text, deals.responsible_user_id, deals.direction_id, deals.departure_id, deals.stage_id,
        clients.display_name, clients.avatar_url, count(*) over () as total, row_number() over (order by ${set.order}) as rn
      from deals join clients on clients.id = deals.client_id where ${and(...base, set.where)} order by rn limit ${limit}
    )
    select x.id as "dealId", x.client_id as "clientId", x.display_name as name, x.avatar_url as avatar, dir.name as direction, dep.title as departure, s.name as stage, s.color as "stageColor",
      x.responsible_user_id as "responsibleUserId", left(w.text, 400) as text, w.dir, w.platform, w.at, x.next_step_at as "stepAt", x.next_step_text as "stepText", x.total::int as total
    from x join stages s on s.id = x.stage_id left join directions dir on dir.id = x.direction_id left join departures dep on dep.id = x.departure_id
    left join lateral (${words}) w on true order by x.rn`) as unknown as (TodayRow & { total: number })[];
  return { total: rows[0]?.total ?? 0, rows: rows.map(({ total: _, ...r }) => r) };
}

async function taskList(ex: Executor, user: User, mine: boolean, limit: number, now: Date): Promise<TodayList<TodayTask>> {
  // Чужі задачі бачить той, хто бачить усі записи
  const own = mine || user.permissions.scope === "own";
  const rows = await ex.execute(sql`select t.id, t.title, t.due_at as "dueAt", t.client_id as "clientId", t.deal_id as "dealId", c.display_name as "clientName", t.assignee_user_id as "assigneeUserId",
      count(*) over ()::int as total
    from tasks t left join clients c on c.id = t.client_id
    where t.status = 'open' and t.kind <> 'reply' and t.due_at < ${iso(kyivTime(addDays(kyivDay(now), 1)))} and (c.id is null or (c.excluded_at is null and c.deleted_at is null))
      ${own ? sql`and t.assignee_user_id = ${user.id}` : sql``} order by t.due_at limit ${limit}`) as unknown as (TodayTask & { total: number })[];
  return { total: rows[0]?.total ?? 0, rows: rows.map(({ total: _, ...r }) => r) };
}

export async function todayData(ex: Executor, user: User, opts: { mine: boolean; limits?: Partial<Record<TodayKey, number>>; tasks: boolean }, now = new Date()): Promise<TodayData> {
  const base = await baseConds(ex, user, opts.mine);
  const n = (k: TodayKey) => Math.min(Math.max(opts.limits?.[k] ?? TODAY_PAGE, 1), 1000);
  const [asked, offered, steps, tasks] = await Promise.all([
    dealList(ex, user, "asked", base, n("asked"), now), dealList(ex, user, "offered", base, n("offered"), now), dealList(ex, user, "steps", base, n("steps"), now),
    opts.tasks ? taskList(ex, user, opts.mine, n("tasks"), now) : { total: 0, rows: [] },
  ]);
  return { asked, offered, steps, tasks };
}

/** Скільки людей чекають відповіді - цифра біля «Сьогодні» в меню */
export async function askedCount(ex: Executor, user: User, now = new Date()): Promise<number> {
  const [r] = await ex.select({ n: sql<number>`count(*)::int` }).from(schema.deals).innerJoin(schema.clients, eq(schema.clients.id, schema.deals.clientId))
    .where(and(...(await baseConds(ex, user, false)), dealSets(now).asked.where));
  return r?.n ?? 0;
}

export type StepInput = { day?: string | null; text?: string | null; done?: boolean; noReply?: boolean };

/**
 * Наступний крок угоди: менеджер ставить дату і що зробити; «Зроблено» - CRM сама нагадає через 2 дні, якщо людина мовчатиме;
 * noReply - повідомлення клієнта відповіді не потребує.
 */
export async function setStep(ex: Executor, actor: Actor, dealId: string, input: StepInput, now = new Date()) {
  const d = await ex.query.deals.findFirst({ where: eq(schema.deals.id, dealId) });
  if (!d || d.deletedAt) throw notFound("Угоду");
  if (d.status !== "open") throw new AppError("deal_closed", "Угоду вже закрито");
  if (input.noReply) {
    await ex.update(schema.deals).set({ customFields: { ...((d.customFields ?? {}) as object), askedIgnoredAt: now.toISOString() }, unreadCount: 0 }).where(eq(schema.deals.id, dealId));
    await audit(ex, actor, "deal.no_reply", "deal", dealId);
    await refreshSignals(ex, [d.clientId], now);
  } else {
    const text = input.text?.trim() || null;
    const set = input.done
      ? { nextStepAt: kyivTime(addDays(kyivDay(now), 2), STEP_HOUR), nextStepText: null, nextStepAuto: true, signalsAt: now }
      : { nextStepAt: input.day ? kyivTime(input.day, STEP_HOUR) : null, nextStepText: input.day ? text : null, nextStepAuto: false };
    await ex.update(schema.deals).set({ ...set, updatedAt: now }).where(eq(schema.deals.id, dealId));
    await recordFieldChanges(ex, actor, "deal", dealId, d as Record<string, unknown>, { nextStepAt: set.nextStepAt, nextStepText: set.nextStepText });
    if (!input.done && !input.day) await refreshSignals(ex, [d.clientId], now);
  }
  return (await ex.query.deals.findFirst({ where: eq(schema.deals.id, dealId) }))!;
}
