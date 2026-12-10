/**
 * Аналітика джерел: скільки звернень, угод і продажів дала кожна реклама / тип звернення.
 * Суми - EUR. Звернення = угода, створена в періоді; продаж = угода в статусі «Успішно».
 */
import { sql } from "drizzle-orm";
import type { Executor } from "../db/client";

export type GroupBy = "inquiry_type" | "audience" | "campaign" | "adset" | "ad" | "direction" | "geo" | "utm_source" | "utm_campaign";

const groupExpr: Record<GroupBy, string> = {
  inquiry_type: "d.inquiry_type::text",
  audience: "tp.audience",
  campaign: "coalesce(tp.campaign_name, tp.campaign_id, tp.utm_campaign)",
  adset: "coalesce(tp.adset_name, tp.adset_id)",
  ad: "coalesce(tp.ad_title, tp.ad_id)",
  direction: "dir.name",
  geo: "tp.geo",
  utm_source: "tp.utm_source",
  utm_campaign: "tp.utm_campaign",
};

export async function sourcesReport(ex: Executor, from: Date, to: Date, groupBy: GroupBy = "inquiry_type") {
  const g = sql.raw(groupExpr[groupBy]);
  const rows = await ex.execute(sql`
    select ${g} as key,
      count(*)::int as deals,
      count(*) filter (where d.status = 'won')::int as won,
      count(*) filter (where d.status = 'lost')::int as lost,
      count(*) filter (where d.is_repeat)::int as repeat,
      coalesce(sum(d.amount_eur) filter (where d.status = 'won'), 0)::text as revenue_eur,
      round(avg(extract(epoch from (d.first_response_at - d.created_at)) / 60) filter (where d.first_response_at is not null))::int as avg_first_response_min
    from deals d
    left join touchpoints tp on tp.id = d.first_touchpoint_id
    left join directions dir on dir.id = coalesce(d.direction_id, tp.direction_id)
    where d.deleted_at is null and d.created_at >= ${from.toISOString()}::timestamptz and d.created_at < ${to.toISOString()}::timestamptz
    group by 1 order by deals desc`);
  return rows as unknown as { key: string | null; deals: number; won: number; lost: number; repeat: number; revenue_eur: string; avg_first_response_min: number | null }[];
}

/** Органіка: скільки підписались і скільки з них потім написали */
export async function subscriptionConversion(ex: Executor, from: Date, to: Date) {
  const rows = await ex.execute(sql`
    with subs as (
      select distinct on (tp.client_id) tp.client_id, tp.occurred_at from touchpoints tp
      where tp.inquiry_type = 'subscription' and tp.occurred_at >= ${from.toISOString()}::timestamptz and tp.occurred_at < ${to.toISOString()}::timestamptz
      order by tp.client_id, tp.occurred_at)
    select count(*)::int as subscribed,
      count(*) filter (where exists (select 1 from messages m where m.client_id = s.client_id and m.direction = 'in' and m.sender_type = 'client' and m.sent_at >= s.occurred_at))::int as wrote,
      count(*) filter (where exists (select 1 from deals d where d.client_id = s.client_id and d.status = 'won' and d.created_at >= s.occurred_at - interval '1 day'))::int as bought
    from subs s`);
  return (rows as unknown as { subscribed: number; wrote: number; bought: number }[])[0];
}

/** Воронка: скільки угод на кожному етапі зараз */
export async function funnelSnapshot(ex: Executor, pipelineCode = "main") {
  const rows = await ex.execute(sql`
    select s.code, s.name, s.sort, count(d.id)::int as deals
    from stages s join pipelines p on p.id = s.pipeline_id
    left join deals d on d.stage_id = s.id and d.deleted_at is null
    where p.code = ${pipelineCode} group by s.id order by s.sort`);
  return rows as unknown as { code: string; name: string; sort: number; deals: number }[];
}

