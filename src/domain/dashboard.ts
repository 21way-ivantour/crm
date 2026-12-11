/**
 * Головний дашборд (Журнал правок, запис 17, рішення 13): по кожному напрямку звернення, угоди, продажі;
 * воронка по етапах «зараз» і «за період» з конверсією; набір виїздів. Без видалених угод і контактів «Поза воронкою».
 */
import { sql } from "drizzle-orm";
import type { Executor } from "../db/client";

const iso = (d: Date) => d.toISOString();

export async function dashboard(ex: Executor, o: { from: Date; to: Date; pipelineCode: string; directionId?: string | null }) {
  const byDirection = (await ex.execute(sql`
    with tps as (
      select coalesce(tp.direction_id, d.direction_id) as dir, count(*)::int as inquiries
      from touchpoints tp join clients c on c.id = tp.client_id and c.excluded_at is null
      left join deals d on d.id = tp.deal_id
      where tp.occurred_at >= ${iso(o.from)}::timestamptz and tp.occurred_at <= ${iso(o.to)}::timestamptz
        and (d.id is null or d.deleted_at is null)
      group by 1),
    ds as (
      select d.direction_id as dir,
        count(*) filter (where d.created_at >= ${iso(o.from)}::timestamptz and d.created_at <= ${iso(o.to)}::timestamptz)::int as deals,
        -- Продаж = отримано аванс (або угода успішна без відмітки авансу), за датою авансу
        count(*) filter (where (d.advance_paid_at is not null or d.status = 'won') and coalesce(d.advance_paid_at, d.closed_at) >= ${iso(o.from)}::timestamptz and coalesce(d.advance_paid_at, d.closed_at) <= ${iso(o.to)}::timestamptz)::int as won,
        coalesce(sum(coalesce(d.amount_eur, d.advance_amount_eur)) filter (where (d.advance_paid_at is not null or d.status = 'won') and coalesce(d.advance_paid_at, d.closed_at) >= ${iso(o.from)}::timestamptz and coalesce(d.advance_paid_at, d.closed_at) <= ${iso(o.to)}::timestamptz), 0)::text as revenue,
        count(*) filter (where d.status = 'open')::int as open_now
      from deals d join clients c on c.id = d.client_id and c.excluded_at is null
      where d.deleted_at is null group by 1)
    select dir.id, coalesce(dir.name, 'Не визначено') as name,
      coalesce(t.inquiries, 0) as inquiries, coalesce(ds.deals, 0) as deals, coalesce(ds.won, 0) as won,
      coalesce(ds.revenue, '0') as revenue, coalesce(ds.open_now, 0) as open_now
    from (select id, name from directions where is_active union all select null, null) dir
    left join tps t on t.dir is not distinct from dir.id
    left join ds on ds.dir is not distinct from dir.id
    where coalesce(t.inquiries, 0) + coalesce(ds.deals, 0) + coalesce(ds.won, 0) + coalesce(ds.open_now, 0) > 0
    order by coalesce(t.inquiries, 0) + coalesce(ds.deals, 0) desc`)) as unknown as {
      id: string | null; name: string; inquiries: number; deals: number; won: number; revenue: string; open_now: number;
    }[];

  const dirCond = o.directionId === "none" ? sql`and d.direction_id is null` : o.directionId ? sql`and d.direction_id = ${o.directionId}` : sql``;
  const funnel = (await ex.execute(sql`
    with cohort as (
      select d.id from deals d join clients c on c.id = d.client_id and c.excluded_at is null
      join pipelines p on p.id = d.pipeline_id and p.code = ${o.pipelineCode}
      where d.deleted_at is null and d.created_at >= ${iso(o.from)}::timestamptz and d.created_at <= ${iso(o.to)}::timestamptz ${dirCond}),
    deepest as (
      select h.deal_id, max(case when st.kind = 'won' then 1000000 else st.sort end) as max_sort
      from deal_stage_history h join stages st on st.id = h.to_stage_id
      where h.deal_id in (select id from cohort) and st.kind in ('open', 'won') group by h.deal_id)
    select s.id, s.name, s.color, s.kind, s.sort,
      (select count(*)::int from deals d join clients c on c.id = d.client_id and c.excluded_at is null
        where d.stage_id = s.id and d.deleted_at is null and (s.kind = 'open' or (d.closed_at >= ${iso(o.from)}::timestamptz and d.closed_at <= ${iso(o.to)}::timestamptz)) ${dirCond}) as now,
      case when s.kind = 'open' then
        -- дійшла до робочого етапу = побувала на ньому або на будь-якому пізнішому робочому чи на «Успішно»
        (select count(*)::int from deepest m where m.max_sort >= s.sort)
      else (select count(distinct h.deal_id)::int from deal_stage_history h where h.to_stage_id = s.id and h.deal_id in (select id from cohort)) end as reached
    from stages s join pipelines p on p.id = s.pipeline_id
    where p.code = ${o.pipelineCode} and s.is_active order by s.sort`)) as unknown as {
      id: string; name: string; color: string | null; kind: "open" | "won" | "lost"; sort: number; now: number; reached: number;
    }[];
  const cohort = (await ex.execute(sql`
    select count(*)::int as n, count(*) filter (where (d.advance_paid_at is not null or d.status = 'won'))::int as sold
    from deals d join clients c on c.id = d.client_id and c.excluded_at is null
    where d.deleted_at is null and d.created_at >= ${iso(o.from)}::timestamptz and d.created_at <= ${iso(o.to)}::timestamptz ${dirCond}
      and (d.pipeline_id = (select id from pipelines where code = ${o.pipelineCode})
        or exists (select 1 from deal_stage_history h join stages st on st.id = h.from_stage_id join pipelines pp on pp.id = st.pipeline_id
                   where h.deal_id = d.id and pp.code = ${o.pipelineCode}))`)) as unknown as { n: number; sold: number }[];

  const departures = (await ex.execute(sql`
    select dep.id, dep.title, dep.start_date, dep.end_date, dep.seat_limit, dir.name as direction,
      (select count(*)::int from deals d join clients c on c.id = d.client_id and c.excluded_at is null where d.departure_id = dep.id and (d.advance_paid_at is not null or d.status = 'won') and d.status <> 'lost' and d.deleted_at is null) as won,
      (select count(*)::int from deals d join clients c on c.id = d.client_id and c.excluded_at is null where d.departure_id = dep.id and d.status = 'open' and d.advance_paid_at is null and d.deleted_at is null) as open
    from departures dep left join directions dir on dir.id = dep.direction_id
    where dep.end_date is null or dep.end_date >= current_date
    order by dep.start_date nulls last limit 30`)) as unknown as {
      id: string; title: string; start_date: string | null; end_date: string | null; seat_limit: number | null; direction: string | null; won: number; open: number;
    }[];

  return { byDirection, funnel, cohort: cohort[0]?.n ?? 0, cohortSold: cohort[0]?.sold ?? 0, departures };
}
