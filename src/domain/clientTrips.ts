/** Список клієнтів (запис 151): скільки поїздок, на яку суму, останній тур і що цікавить зараз */
import { sql } from "drizzle-orm";
import type { Executor } from "../db/client";

export type ClientTrips = {
  trips: number;
  /** Вартість броней; дитину враховано в броні того, хто платить. null - немає доступу до оплат */
  spent: number | null;
  last: { id: string; title: string; start: string | null; upcoming: boolean } | null;
  interest: { title: string; start: string | null } | null;
};

export async function clientTrips(ex: Executor, ids: string[], opts: { money: boolean; today: string }): Promise<Map<string, ClientTrips>> {
  const out = new Map<string, ClientTrips>();
  if (!ids.length) return out;
  const list = sql.join(ids.map((x) => sql`${x}::uuid`), sql`, `);
  const rows = await ex.execute(sql`with b as (
      select b.client_id, b.price_eur, d.id, d.title, d.start_date, d.direction_id,
        row_number() over (partition by b.client_id order by d.start_date desc nulls last, b.created_at desc) as n
      from bookings b left join departures d on d.id = b.departure_id where b.client_id in (${list}) and b.status <> 'Відміна'),
    i as (
      select distinct on (dl.client_id) dl.client_id, coalesce(dp.title, dr.name) as title, dp.start_date
      from deals dl join pipelines p on p.id = dl.pipeline_id left join directions dr on dr.id = dl.direction_id left join departures dp on dp.id = dl.departure_id
      where dl.client_id in (${list}) and dl.deleted_at is null and dl.status = 'open' and p.code <> 'product' and coalesce(dl.departure_id, dl.direction_id) is not null
        and (dp.start_date is null or dp.start_date >= ${opts.today}::date)
        and not exists (select 1 from b where b.client_id = dl.client_id and (b.id = dl.departure_id or (dl.departure_id is null and b.direction_id = dl.direction_id and b.start_date >= ${opts.today}::date)))
      order by dl.client_id, dl.created_at desc)
    select c.id, count(b.client_id)::int as trips, coalesce(sum(b.price_eur), 0)::float8 as spent,
      max(b.id::text) filter (where b.n = 1) as last_id, max(b.title) filter (where b.n = 1) as last_title, max(b.start_date::text) filter (where b.n = 1) as last_start,
      max(i.title) as interest, max(i.start_date::text) as interest_start
    from clients c left join b on b.client_id = c.id left join i on i.client_id = c.id where c.id in (${list}) group by c.id`) as unknown as
    { id: string; trips: number; spent: number; last_id: string | null; last_title: string | null; last_start: string | null; interest: string | null; interest_start: string | null }[];
  for (const r of rows) out.set(r.id, {
    trips: r.trips, spent: opts.money ? r.spent : null,
    last: r.last_id ? { id: r.last_id, title: r.last_title!, start: r.last_start, upcoming: !!r.last_start && r.last_start >= opts.today } : null,
    interest: r.interest ? { title: r.interest, start: r.interest_start } : null,
  });
  return out;
}
