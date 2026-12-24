/**
 * Аналітика джерел: скільки звернень, угод і продажів дала кожна реклама / тип звернення.
 * Суми - EUR. Звернення = угода, створена в періоді; продаж = угода в статусі «Успішно».
 * Видалені угоди і контакти «Поза воронкою» не рахуються ніде.
 */
import { sql } from "drizzle-orm";
import type { Executor } from "../db/client";
import { dealFilterConds, type Filter } from "./filters";

export type GroupBy = "inquiry_type" | "audience" | "campaign" | "adset" | "ad" | "direction" | "geo" | "utm_source" | "utm_medium" | "utm_campaign" | "utm_content" | "manager" | "channel" | "pipeline";
export const GROUP_BY: GroupBy[] = ["inquiry_type", "audience", "campaign", "adset", "ad", "direction", "geo", "utm_source", "utm_medium", "utm_campaign", "utm_content", "manager", "channel", "pipeline"];

const groupExpr: Record<GroupBy, string> = {
  inquiry_type: "deals.inquiry_type::text",
  audience: "tp.audience",
  campaign: "coalesce(tp.campaign_name, tp.campaign_id, tp.utm_campaign)",
  adset: "coalesce(tp.adset_name, tp.adset_id)",
  ad: "coalesce(tp.ad_title, tp.ad_id)",
  direction: "dir.name",
  geo: "tp.geo",
  utm_source: "tp.utm_source",
  utm_medium: "tp.utm_medium",
  utm_campaign: "tp.utm_campaign",
  utm_content: "tp.utm_content",
  manager: "u.full_name",
  channel: "ca.name",
  pipeline: "p.name",
};

export async function sourcesReport(ex: Executor, from: Date, to: Date, groupBy: GroupBy = "inquiry_type", filter: Filter = {}) {
  const g = sql.raw(groupExpr[groupBy]);
  const extra = dealFilterConds(filter);
  const rows = await ex.execute(sql`
    select ${g} as key,
      count(*)::int as deals,
      count(*) filter (where deals.advance_paid_at is not null or deals.status = 'won')::int as won,
      count(*) filter (where deals.status = 'lost')::int as lost,
      count(*) filter (where deals.is_repeat)::int as repeat,
      coalesce(sum(coalesce(deals.amount_eur, deals.advance_amount_eur)) filter (where deals.advance_paid_at is not null or deals.status = 'won'), 0)::text as revenue_eur,
      round(avg(extract(epoch from (deals.first_response_at - deals.created_at)) / 60) filter (where deals.first_response_at is not null))::int as avg_first_response_min
    from deals
    join clients on clients.id = deals.client_id
    join pipelines p on p.id = deals.pipeline_id
    left join touchpoints tp on tp.id = deals.first_touchpoint_id
    left join channel_accounts ca on ca.id = tp.channel_account_id
    left join users u on u.id = deals.responsible_user_id
    left join directions dir on dir.id = coalesce(deals.direction_id, tp.direction_id)
    where deals.deleted_at is null and deals.created_at >= ${from.toISOString()}::timestamptz and deals.created_at < ${to.toISOString()}::timestamptz
      ${extra.length ? sql`and ${sql.join(extra, sql` and `)}` : sql``}
    group by 1 order by deals desc`);
  return rows as unknown as { key: string | null; deals: number; won: number; lost: number; repeat: number; revenue_eur: string; avg_first_response_min: number | null }[];
}

/** Органіка: скільки підписались і скільки з них потім написали */
export async function subscriptionConversion(ex: Executor, from: Date, to: Date) {
  const rows = await ex.execute(sql`
    with subs as (
      select distinct on (tp.client_id) tp.client_id, tp.occurred_at from touchpoints tp
      join clients c on c.id = tp.client_id and c.excluded_at is null
      where tp.inquiry_type = 'subscription' and tp.occurred_at >= ${from.toISOString()}::timestamptz and tp.occurred_at < ${to.toISOString()}::timestamptz
      order by tp.client_id, tp.occurred_at)
    select count(*)::int as subscribed,
      count(*) filter (where exists (select 1 from messages m where m.client_id = s.client_id and m.direction = 'in' and m.sender_type = 'client' and m.sent_at >= s.occurred_at))::int as wrote,
      count(*) filter (where exists (select 1 from deals d where d.client_id = s.client_id and (d.status = 'won' or d.advance_paid_at is not null) and d.deleted_at is null and d.created_at >= s.occurred_at - interval '1 day'))::int as bought
    from subs s`);
  return (rows as unknown as { subscribed: number; wrote: number; bought: number }[])[0];
}

/** Воронка: скільки угод на кожному етапі зараз */
export async function funnelSnapshot(ex: Executor, pipelineCode = "main") {
  const rows = await ex.execute(sql`
    select s.code, s.name, s.sort, count(d.id)::int as deals
    from stages s join pipelines p on p.id = s.pipeline_id
    left join deals d on d.stage_id = s.id and d.deleted_at is null
      and exists (select 1 from clients c where c.id = d.client_id and c.excluded_at is null)
    where p.code = ${pipelineCode} and s.is_active group by s.id order by s.sort`);
  return rows as unknown as { code: string; name: string; sort: number; deals: number }[];
}

/**
 * Шлях клієнта (запис 112): графічна воронка від звернення до відгуку через «Продажі» і «Продукт».
 * Когорта - угоди «Продажів», створені в періоді (угода з авансом переходить у «Продукт» тією ж угодою).
 * Крок пройдено, якщо угода побувала на цьому етапі або на будь-якому пізнішому (за історією етапів і поточним етапом);
 * «База клієнтів» і «Відмова» - не кроки. Аванс зараховує крок «Аванс» навіть без запису в історії.
 * «Зараз» - скільки відкритих угод стоїть на цьому етапі прямо зараз (без періоду).
 */
export const PATH_STEPS: { code: string; name: string; rank: number }[] = [
  { code: "new_inquiry", name: "Звернення", rank: 1 },
  { code: "in_work", name: "В роботі", rank: 2 },
  { code: "qualification", name: "Кваліфікація", rank: 3 },
  { code: "followup", name: "Переписка / консультація", rank: 4 },
  { code: "booking", name: "Аванс", rank: 5 },
  { code: "on_tour", name: "В турі", rank: 6 },
  { code: "review", name: "Відгук", rank: 7 },
];

const RANK_SQL = `case v.code ${PATH_STEPS.map((s) => `when '${s.code}' then ${s.rank}`).join(" ")} when 'won' then 5 when 'paid_full' then 5 when 'in_group' then 5 else 0 end`;

export async function clientPath(ex: Executor, o: { from: Date; to: Date; directionId?: string | null; source?: "ads" | "organic" | null }) {
  const dir = o.directionId === "none" ? sql`and d.direction_id is null` : o.directionId ? sql`and d.direction_id = ${o.directionId}::uuid` : sql``;
  const src = o.source === "ads" ? sql`and d.inquiry_type in ('ad_cold','ad_retarget','ad_lookalike','ad_other')`
    : o.source === "organic" ? sql`and d.inquiry_type in ('subscription','organic','threads')` : sql``;
  const rows = (await ex.execute(sql`
    with cohort as (
      select d.id, d.stage_id, d.advance_paid_at from deals d
      join clients c on c.id = d.client_id and c.excluded_at is null and c.deleted_at is null
      join pipelines p on p.id = d.pipeline_id and p.code in ('main', 'product', 'repeat')
      join stages cs on cs.id = d.stage_id
      where d.deleted_at is null and cs.code <> 'subscribed'
        and d.created_at >= ${o.from.toISOString()}::timestamptz and d.created_at < ${o.to.toISOString()}::timestamptz ${dir} ${src}),
    visited as (
      select c.id, st.code from cohort c join deal_stage_history h on h.deal_id = c.id join stages st on st.id = h.to_stage_id
      union select c.id, st.code from cohort c join stages st on st.id = c.stage_id)
    select r, count(*)::int as n from (
      select c.id, greatest(coalesce((select max(${sql.raw(RANK_SQL)}) from visited v where v.id = c.id), 0),
        case when c.advance_paid_at is not null then 5 else 0 end) as r
      from cohort c) x group by r`)) as unknown as { r: number; n: number }[];
  const total = rows.reduce((s, x) => s + x.n, 0);
  const now = (await ex.execute(sql`select st.code, count(*)::int as n from deals d
      join stages st on st.id = d.stage_id join clients c on c.id = d.client_id and c.excluded_at is null and c.deleted_at is null
      where d.deleted_at is null and d.status = 'open' ${dir} ${src} group by 1`)) as unknown as { code: string; n: number }[];
  const nowMap = new Map(now.map((x) => [x.code, x.n]));
  let prev: number | null = null;
  const steps = PATH_STEPS.map((s, i) => {
    // Перший крок - уся когорта: кожна угода періоду - це звернення
    const reached = i === 0 ? total : rows.filter((x) => x.r >= s.rank).reduce((a, x) => a + x.n, 0);
    const fromPrev = prev ? Math.round((reached / prev) * 1000) / 10 : null;
    prev = reached;
    return { code: s.code, name: s.name, reached, now: nowMap.get(s.code) ?? 0, fromPrev, fromStart: total ? Math.round((reached / total) * 1000) / 10 : null };
  });
  return { total, steps, base: nowMap.get("no_answer") ?? 0, subscribedNow: nowMap.get("subscribed") ?? 0 };
}
