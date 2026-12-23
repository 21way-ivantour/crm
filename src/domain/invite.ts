/**
 * «Кого запросити» у виїзд (запис 133): усі, хто питав про цей напрямок і не купив, - з угод, рекламних переходів і турових воронок Kommo.
 * Без тих, хто вже їде, їхав у цю країну, має бронь на ці ж дати або позначений «Поза воронкою».
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { schema, type Executor } from "../db/client";
import { notFound } from "../lib/errors";
import { sameCountry } from "../lib/countries";
import type { Permissions } from "../lib/permissions";
import { clientScope } from "./access";
import { audit, type Actor } from "./audit";

export type InviteRow = {
  clientId: string; dealId: string | null; name: string; avatar: string | null; phone: string | null; responsibleUserId: string | null;
  /** departure - питав саме про цей заїзд, direction - про цей напрямок, country - про цю країну */
  match: "departure" | "direction" | "country"; asked: string | null; stage: string | null; lostReason: string | null; kommo: string | null; peopleCount: number | null;
  lastAt: string | null; lastText: string | null; lastDir: "in" | "out" | null; invitedAt: string | null; invitedBy: string | null; canWrite: boolean;
};
export type InviteList = { free: number | null; total: number; rows: InviteRow[] };
const LIMIT = 1500;
/** Етапи Kommo, де людина вже купила або їздила */
const KOMMO_BOUGHT = "успішн|успешн|аванс|супровод|сопровожд|оплат|бронь|брон[юь]|в турі|тур заверш|відгук|отзыв";

export async function inviteList(ex: Executor, user: { id: string; permissions: Permissions }, departureId: string): Promise<InviteList> {
  const [dep] = await ex.select({ d: schema.departures, direction: schema.directions.name }).from(schema.departures)
    .leftJoin(schema.directions, eq(schema.directions.id, schema.departures.directionId)).where(eq(schema.departures.id, departureId));
  if (!dep) throw notFound("Виїзд");
  const [seats] = await ex.execute(sql`select coalesce(sum(b.seats), 0)::int as n from bookings b where b.departure_id = ${departureId} and b.status <> 'Відміна'`) as unknown as { n: number }[];
  const free = dep.d.seatLimit == null ? null : Math.max(0, dep.d.seatLimit - seats!.n);
  const country = dep.direction ?? dep.d.title;
  const dirs = (await ex.select({ id: schema.directions.id, name: schema.directions.name }).from(schema.directions)).filter((x) => sameCountry(x.name, country)).map((x) => x.id);
  const kommo = (await ex.selectDistinct({ p: schema.kommoLeadsTable.pipeline }).from(schema.kommoLeadsTable)).map((x) => x.p).filter((p) => sameCountry(p, country));
  const uuids = (list: string[]) => (list.length ? sql`(${sql.join(list.map((x) => sql`${x}::uuid`), sql`, `)})` : sql`(null::uuid)`);
  const texts = (list: string[]) => (list.length ? sql`(${sql.join(list.map((x) => sql`${x}`), sql`, `)})` : sql`(null::text)`);
  const start = dep.d.startDate, end = dep.d.endDate ?? dep.d.startDate;
  const scope = await clientScope(ex, user);
  const ch = user.permissions.channels;
  const channel = ch === "*" ? sql`` : ch.length ? sql`and exists (select 1 from conversations cv where cv.id = m.conversation_id and cv.channel_account_id in ${uuids(ch)})` : sql`and false`;

  const rows = await ex.execute(sql`
    with src as (
      select d.client_id, case when d.departure_id = ${departureId} then 1 when coalesce(d.direction_id, dp.direction_id) = ${dep.d.directionId} then 2 else 3 end as rank,
          d.id as deal_id, null::text as kommo, d.last_activity_at as at, coalesce(dp.title, dir.name) as asked
        from deals d left join departures dp on dp.id = d.departure_id left join directions dir on dir.id = d.direction_id
        where d.deleted_at is null and (d.direction_id in ${uuids(dirs)} or dp.direction_id in ${uuids(dirs)} or d.departure_id = ${departureId})
      union all
      select t.client_id, case when t.direction_id = ${dep.d.directionId} then 2 else 3 end, null, null, t.occurred_at, dir.name
        from touchpoints t join directions dir on dir.id = t.direction_id where t.direction_id in ${uuids(dirs)}
      union all
      select kc.client_id, 3, null, k.status, k.updated_at, k.pipeline from kommo_leads k join kommo_contacts kc on kc.contact_id = k.contact_id
        where kc.client_id is not null and k.pipeline in ${texts(kommo)}
    ), people as (
      select client_id, min(rank) as rank, (array_agg(kommo order by at desc) filter (where kommo is not null))[1] as kommo, (array_agg(asked order by rank, at desc))[1] as asked,
        bool_or(coalesce(kommo ~* ${KOMMO_BOUGHT}, false)) as bought
      from src group by client_id
    ), fit as (
      select people.*, clients.display_name, clients.avatar_url, clients.primary_phone, clients.responsible_user_id as client_user from people join clients on clients.id = people.client_id
      where not people.bought and clients.deleted_at is null and clients.excluded_at is null ${scope ? sql`and ${scope}` : sql``}
        and not exists (select 1 from bookings b left join departures bd on bd.id = b.departure_id where b.client_id = clients.id and b.status <> 'Відміна'
          and (bd.direction_id in ${uuids(dirs)} or b.departure_id = ${departureId} or (bd.start_date <= ${end}::date and coalesce(bd.end_date, bd.start_date) >= ${start}::date)))
        and not exists (select 1 from deals pd left join departures pp on pp.id = pd.departure_id where pd.client_id = clients.id and pd.deleted_at is null and pd.advance_paid_at is not null
          and (pd.direction_id in ${uuids(dirs)} or pp.direction_id in ${uuids(dirs)}))
    )
    select f.client_id as "clientId", dl.id as "dealId", f.display_name as name, f.avatar_url as avatar, f.primary_phone as phone, coalesce(dl.responsible_user_id, f.client_user) as "responsibleUserId",
      case f.rank when 1 then 'departure' when 2 then 'direction' else 'country' end as match, f.asked, dl.stage, dl.lost_reason as "lostReason", f.kommo, dl.people_count as "peopleCount",
      lm.sent_at as "lastAt", lm.text as "lastText", lm.dir as "lastDir", i.created_at as "invitedAt", iu.full_name as "invitedBy", lm.sent_at is not null as "canWrite", count(*) over ()::int as total
    from fit f
    left join lateral (select d.id, d.responsible_user_id, d.lost_reason, d.people_count, s.name as stage from deals d join stages s on s.id = d.stage_id
      where d.client_id = f.client_id and d.deleted_at is null order by (d.status = 'open') desc, d.last_activity_at desc limit 1) dl on true
    left join lateral (select m.sent_at, m.direction::text as dir, coalesce(nullif(left(m.text, 200), ''), 'Вкладення') as text from messages m
      where m.client_id = f.client_id and m.deleted_at is null and (m.meta->>'dupOf') is null ${channel} order by m.sent_at desc limit 1) lm on true
    left join departure_invites i on i.departure_id = ${departureId} and i.client_id = f.client_id left join users iu on iu.id = i.by_user_id
    order by f.rank, lm.sent_at desc nulls last limit ${LIMIT}`) as unknown as (InviteRow & { total: number })[];
  return { free, total: rows[0]?.total ?? 0, rows: rows.map(({ total: _, ...r }) => r) };
}

/** Позначка «Запрошено»: щоб двоє менеджерів не писали тій самій людині */
export async function markInvited(ex: Executor, actor: Actor, departureId: string, clientIds: string[], invited: boolean) {
  if (!clientIds.length) return { ok: true };
  if (invited) await ex.insert(schema.departureInvites).values(clientIds.map((clientId) => ({ departureId, clientId, byUserId: actor.userId }))).onConflictDoNothing();
  else await ex.delete(schema.departureInvites).where(and(eq(schema.departureInvites.departureId, departureId), inArray(schema.departureInvites.clientId, clientIds)));
  await audit(ex, actor, invited ? "departure.invited" : "departure.invite_undo", "departure", departureId, { clients: clientIds.length });
  return { ok: true };
}
