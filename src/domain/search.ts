/** Загальний пошук угорі кожної сторінки (запис 151): люди за імʼям, телефоном, ніком, поштою чи № договору і виїзди за назвою */
import { sql, type SQL } from "drizzle-orm";
import type { Executor } from "../db/client";
import { normalizePhone } from "../lib/contacts";

export type FoundClient = {
  id: string; displayName: string; avatarUrl: string | null; primaryPhone: string | null; username: string | null; excluded: boolean;
  dealId: string | null; stage: string | null; pipeline: string | null; trips: number; unread: number;
};
export type FoundDeparture = { id: string; title: string; startDate: string | null; endDate: string | null };

export async function globalSearch(ex: Executor, q: string, scope: SQL | null, opts: { departures: boolean }) {
  const term = q.trim().slice(0, 100);
  if (term.length < 2) return { clients: [] as FoundClient[], departures: [] as FoundDeparture[] };
  const esc = term.replace(/[\\%_]/g, "\\$&");
  const like = `%${esc}%`, start = `${esc}%`, nick = `${esc.replace(/^@/, "")}%`;
  const digits = term.replace(/\D/g, "");
  const phone = normalizePhone(term);
  const byPhone = /^[\d\s()+-]+$/.test(term) && digits.length >= 4;
  const rows = await ex.execute(sql`select clients.id, clients.display_name, clients.avatar_url, clients.primary_phone, clients.excluded_at is not null as excluded,
      (select ci.username from channel_identities ci where ci.client_id = clients.id and ci.username is not null order by (ci.username ilike ${nick}) desc limit 1) as username,
      d.id as deal_id, d.stage, d.pipeline, coalesce(d.unread_count, 0) as unread,
      (select count(distinct coalesce(b.departure_id, b.id))::int from bookings b where b.client_id = clients.id and b.status <> 'Відміна') as trips
    from clients
    left join lateral (select dd.id, dd.unread_count, s.name as stage, p.name as pipeline from deals dd join stages s on s.id = dd.stage_id join pipelines p on p.id = dd.pipeline_id
      where dd.client_id = clients.id and dd.deleted_at is null order by (dd.status = 'open') desc, dd.last_activity_at desc limit 1) d on true
    where clients.deleted_at is null and clients.merged_into_id is null ${scope ? sql`and ${scope}` : sql``}
      and (clients.display_name ilike ${like}
        or exists (select 1 from channel_identities ci where ci.client_id = clients.id and coalesce(ci.username, ci.folder_name) ilike ${nick})
        or exists (select 1 from client_contacts cc where cc.client_id = clients.id and (cc.value = ${phone ?? term.toLowerCase()} or cc.value ilike ${byPhone ? `%${digits}%` : like}))
        ${byPhone ? sql`or clients.primary_phone like ${`%${digits}%`}` : sql``}
        or exists (select 1 from bookings b where b.client_id = clients.id and b.contract_no = ${term}))
    order by (clients.display_name ilike ${start}) desc, (clients.customer_since is not null) desc, clients.last_activity_at desc nulls last limit 8`) as unknown as Record<string, any>[];
  const deps = opts.departures ? await ex.execute(sql`select dep.id, dep.title, dep.start_date::text as start_date, dep.end_date::text as end_date from departures dep left join directions dr on dr.id = dep.direction_id
    where dep.title ilike ${like} or dr.name ilike ${like} order by (dep.end_date >= current_date) desc, abs(dep.start_date - current_date) limit 4`) as unknown as Record<string, any>[] : [];
  return {
    clients: rows.map((r): FoundClient => ({ id: r.id, displayName: r.display_name, avatarUrl: r.avatar_url, primaryPhone: r.primary_phone, username: r.username, excluded: r.excluded,
      dealId: r.deal_id, stage: r.stage, pipeline: r.pipeline, trips: r.trips, unread: r.unread })),
    departures: deps.map((d): FoundDeparture => ({ id: d.id, title: d.title, startDate: d.start_date, endDate: d.end_date })),
  };
}
