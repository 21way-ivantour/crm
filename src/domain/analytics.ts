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
