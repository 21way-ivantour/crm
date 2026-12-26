/**
 * Люди, яких привела реклама (запис 151): хто саме стоїть за цифрами рядка в «Маркетингу» - кампанії, групи, креативу, аудиторії чи джерела.
 * Умови ті самі, що у звіті (marketing.ts): рекламні дотики періоду («Заявки») і угоди, створені в періоді («Звернень»).
 */
import { sql, type SQL } from "drizzle-orm";
import type { Executor } from "../db/client";
import { AD_TYPES, keys, QUAL, REVENUE, type MGroup } from "./marketing";

export type AdPerson = {
  clientId: string; name: string; avatarUrl: string | null; at: string; type: string; ads: { id: string | null; name: string | null }[];
  touches: number; returning: boolean; isLead: boolean;
  dealId: string | null; dealTitle: string | null; stage: string | null; pipeline: string | null; dealStatus: string | null; lostReason: string | null;
  direction: string | null; responsible: string | null; qualified: boolean; advanceAt: string | null; revenue: number;
  conversationId: string | null; platform: string | null; account: string | null;
  sent: number; received: number; replyMinutes: number | null; lastText: string | null; lastOut: boolean | null; lastAt: string | null; waiting: boolean;
};

export async function adPeople(ex: Executor, o: { from: Date; to: Date; group: MGroup; key: string | null; direction?: string | null; scope?: SQL | null; limit?: number }): Promise<AdPerson[]> {
  const k = keys(o.group);
  const f = o.from.toISOString(), t = o.to.toISOString();
  const is = (key: SQL) => (o.key === null ? sql`${key} is null` : sql`${key} = ${o.key}`);
  const dir = (e: SQL) => (o.direction === "none" ? sql`and ${e} is null` : o.direction ? sql`and ${e} = ${o.direction}::uuid` : sql``);
  const rows = await ex.execute(sql`
    with hit as (
      select tp.client_id, tp.id as tp_id, tp.occurred_at as at, tp.inquiry_type::text as type, tp.deal_id, true as lead
      from touchpoints tp
      left join ad_catalog c on c.ad_id = tp.ad_id
      left join deals d on d.id = tp.deal_id
      where tp.inquiry_type in ${AD_TYPES} and tp.occurred_at >= ${f}::timestamptz and tp.occurred_at < ${t}::timestamptz
        and (d.id is null or d.deleted_at is null) and ${is(k.lead)} ${dir(sql`coalesce(tp.direction_id, c.direction_id, d.direction_id)`)}
      union all
      select d.client_id, tp.id, d.created_at, d.inquiry_type::text, d.id, false
      from deals d
      left join touchpoints tp on tp.id = d.first_touchpoint_id
      left join ad_catalog c on c.ad_id = tp.ad_id
      where d.deleted_at is null and d.created_at >= ${f}::timestamptz and d.created_at < ${t}::timestamptz and ${is(k.deal)} ${dir(sql`coalesce(d.direction_id, tp.direction_id)`)}
    ), who as (
      select h.client_id, min(h.at) as at, bool_or(h.lead) as lead, count(distinct h.tp_id) filter (where h.lead)::int as touches,
        (array_agg(h.type order by h.lead desc, h.at) filter (where h.type is not null))[1] as type,
        -- Угода, з якою працюють: з авансом, далі та, що з цього звернення, далі найсвіжіша
        (array_agg(h.deal_id order by (h.deal_id is null), h.at desc))[1] as deal_id
      from hit h join clients clients on clients.id = h.client_id and clients.excluded_at is null and clients.deleted_at is null
      ${o.scope ? sql`where ${o.scope}` : sql``}
      group by h.client_id order by min(h.at) desc limit ${o.limit ?? 1000}
    )
    select w.client_id, cl.display_name as name, cl.avatar_url, w.at, w.type, w.lead, w.touches,
      (exists (select 1 from touchpoints p where p.client_id = w.client_id and p.occurred_at < w.at - interval '1 hour')
        or exists (select 1 from deals o where o.client_id = w.client_id and o.created_at < w.at - interval '1 hour' and o.deleted_at is null)
        or exists (select 1 from bookings ob where ob.client_id = w.client_id and ob.contract_date < w.at::date)) as returning,
      (select jsonb_agg(distinct jsonb_build_object('id', x.ad_id, 'name', coalesce(ac.ad_name, x.ad_title, x.ad_id))) from touchpoints x left join ad_catalog ac on ac.ad_id = x.ad_id
        where x.id in (select h.tp_id from hit h where h.client_id = w.client_id) and x.ad_id is not null) as ads,
      d.id as deal_id, d.title as deal_title, s.name as stage, pl.name as pipeline, d.status::text as deal_status, d.lost_reason, d.advance_paid_at,
      case when d.id is null then false else ${QUAL} end as qualified, case when d.advance_paid_at is null then 0 else (${REVENUE})::float end as revenue,
      dr.name as direction, u.full_name as responsible, d.asked_at is not null as waiting,
      cv.id as conversation_id, cv.platform, cv.account, m.sent, m.received, m.reply_min, lm.text as last_text, lm.direction = 'out' as last_out, lm.sent_at as last_at,
      lm.kind as last_kind
    from who w
    join clients cl on cl.id = w.client_id
    left join lateral (select dd.* from deals dd where dd.client_id = w.client_id and dd.deleted_at is null
      order by (dd.advance_paid_at is not null and dd.advance_paid_at >= w.at - interval '1 day') desc, (dd.id = w.deal_id) desc, (dd.status = 'open') desc, dd.created_at desc limit 1) d on true
    left join stages s on s.id = d.stage_id
    left join pipelines pl on pl.id = d.pipeline_id
    left join directions dr on dr.id = d.direction_id
    left join users u on u.id = d.responsible_user_id
    left join lateral (select c.id, a.platform::text as platform, a.name as account from conversations c join channel_accounts a on a.id = c.channel_account_id
      where c.client_id = w.client_id and c.merged_into_id is null and c.kind = 'direct' and c.external_id not like 'comments:%'
      order by (a.id = (select tp2.channel_account_id from touchpoints tp2 where tp2.client_id = w.client_id and tp2.occurred_at >= w.at order by tp2.occurred_at limit 1)) desc nulls last, c.last_message_at desc nulls last limit 1) cv on true
    left join lateral (select count(*) filter (where x.direction = 'out' and x.sender_type <> 'automation')::int as sent, count(*) filter (where x.direction = 'in')::int as received,
        extract(epoch from min(x.sent_at) filter (where x.direction = 'out' and x.sender_type <> 'automation') - min(x.sent_at) filter (where x.direction = 'in'))::float / 60 as reply_min
      from messages x where x.client_id = w.client_id and x.sent_at >= w.at - interval '10 minutes' and x.deleted_at is null and x.meta->>'dupOf' is null) m on true
    left join lateral (select x.text, x.direction, x.sent_at, (select a.kind from attachments a where a.message_id = x.id limit 1) as kind from messages x
      where x.client_id = w.client_id and x.deleted_at is null and x.meta->>'dupOf' is null order by x.sent_at desc limit 1) lm on true
    order by w.at desc`) as unknown as Record<string, any>[];
  const iso = (v: any) => (v ? new Date(v).toISOString() : null);
  return rows.map((r) => ({
    clientId: r.client_id, name: r.name, avatarUrl: r.avatar_url, at: iso(r.at)!, type: r.type, ads: r.ads ?? [], touches: r.touches, returning: r.returning, isLead: r.lead,
    dealId: r.deal_id, dealTitle: r.deal_title, stage: r.stage, pipeline: r.pipeline, dealStatus: r.deal_status, lostReason: r.lost_reason, direction: r.direction, responsible: r.responsible,
    qualified: !!r.qualified, advanceAt: iso(r.advance_paid_at), revenue: Math.round((r.revenue ?? 0) * 100) / 100,
    conversationId: r.conversation_id, platform: r.platform, account: r.account, sent: r.sent ?? 0, received: r.received ?? 0,
    // Від першого повідомлення людини після реклами до нашої першої відповіді; відʼємне - ми написали раніше
    replyMinutes: r.reply_min == null || r.reply_min < 0 ? null : Math.round(r.reply_min),
    lastText: r.last_text ?? (r.last_kind ? "Файл" : null), lastOut: r.last_out, lastAt: iso(r.last_at), waiting: !!r.waiting,
  }));
}
