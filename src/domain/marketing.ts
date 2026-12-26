/**
 * Маркетингова аналітика і юніт-економіка (записи 77, 78).
 *
 * Визначення (усе за обраний період). Валюти (рішення 19.12, запис 111): реклама і все, що з неї рахується (витрати, ціна переписки,
 * заявки, кваліфікованого, CAC) - у валюті кабінету ($), без перерахунку; виручка, броні, аванси - EUR. Курс $→EUR потрібен лише для ROAS
 * і береться автоматично раз на добу (запис 128). Ціна кваліфікованого - лише за угодами з реклами.
 * - Витрати, покази, охоплення, кліки, розпочаті переписки - з рекламного кабінету по днях.
 * - Органіка - угоди з типом «Підписка» або «Органіка» (підписники, які написали самі).
 * - Заявка з реклами - рекламний дотик: людина написала з оголошення (або переслала рекламний пост). Одна людина може
 *   дати кілька заявок: перша - «нова», наступні або з людиною, яка вже була в CRM, - «повторне залучення».
 * - Звернення - угода, створена в періоді (з будь-якого джерела: реклама, підписка, органіка, повторне).
 * - Кваліфікована - угода дійшла до етапу «Кваліфікація» і далі (або кваліфікована в Kommo, або є аванс).
 * - Бронь - угода цього періоду, по якій отримано аванс. Виручка - сума броней угоди (без відмін), інакше сума угоди.
 * - Вартість заявки (CPL) = витрати / заявки з реклами; вартість броні = витрати / броні з реклами; ROAS = виручка з реклами / витрати.
 * - Вартість дотику = витрати цього оголошення за місяць дотику / кількість його заявок за той місяць.
 *   CAC клієнта = сума вартостей його рекламних дотиків до авансу.
 */
import { sql, type SQL } from "drizzle-orm";
import type { Executor } from "../db/client";
import { TZ } from "../lib/kyiv";
import { getSecret, setSecret } from "../lib/settings";
import { remote } from "../connectors/remote";

export type MGroup = "direction" | "audience" | "campaign" | "adset" | "ad" | "source";
export const M_GROUPS: MGroup[] = ["direction", "audience", "campaign", "adset", "ad", "source"];

/** Курс валюти кабінету до EUR - лише для ROAS (виручка в EUR / витрати в $). Введений вручну важливіший за автоматичний */
export async function spendRate() {
  const manual = Number(String((await getSecret("AD_SPEND_EUR_RATE")) ?? "").replace(",", "."));
  if (manual > 0) return manual;
  const auto = Number((await getSecret("AD_SPEND_EUR_RATE_AUTO"))?.split("|")[0]);
  return auto > 0 ? auto : 1;
}

/** Валюта рекламного кабінету (найчастіша в каталозі) */
export async function adCurrency(ex: Executor) {
  return ((await ex.execute(sql`select currency from ad_catalog where currency is not null group by 1 order by count(*) desc limit 1`)) as unknown as { currency: string }[])[0]?.currency ?? "USD";
}

/** Раз на добу: свіжий офіційний курс (запис 128) */
export async function refreshSpendRate(ex: Executor) {
  const today = new Date().toISOString().slice(0, 10);
  const [, day] = (await getSecret("AD_SPEND_EUR_RATE_AUTO"))?.split("|") ?? [];
  if (day === today) return null;
  const currency = (await adCurrency(ex)).toUpperCase();
  const rate = currency === "EUR" ? 1 : await remote.eurRate(currency);
  if (!rate) return null;
  await setSecret("AD_SPEND_EUR_RATE_AUTO", `${rate.toFixed(4)}|${today}|${currency}`, null);
  return rate;
}

export const AD_TYPES = sql.raw(`('ad_cold','ad_retarget','ad_lookalike','ad_other')`);
export const QUAL = sql.raw(`(d.advance_paid_at is not null or d.status = 'won' or (d.custom_fields->'kommo'->>'qualified') = 'true'
  or exists (select 1 from stages s0 where s0.id = d.stage_id and s0.code in ('qualification','followup','booking','won','paid_full','in_group','on_tour','review'))
  or exists (select 1 from deal_stage_history h join stages s1 on s1.id = h.to_stage_id where h.deal_id = d.id and s1.code in ('qualification','followup','booking','won')))`);
export const REVENUE = sql.raw(`coalesce((select sum(b.price_eur) from bookings b where b.deal_id = d.id and b.status <> 'Відміна'), d.amount_eur, d.advance_amount_eur, 0)`);

/** Ключ групування: для витрат (з довідника оголошень c), для дотиків (tp + c), для угод (d + tp) */
export function keys(g: MGroup): { spend: SQL; lead: SQL; deal: SQL } {
  switch (g) {
    case "direction": return { spend: sql`c.direction_id::text`, lead: sql`coalesce(tp.direction_id, c.direction_id, d.direction_id)::text`, deal: sql`coalesce(d.direction_id, tp.direction_id)::text` };
    case "audience": return { spend: sql`coalesce(c.audience, 'other')`, lead: sql`coalesce(c.audience, tp.audience, 'other')`, deal: sql`coalesce(c.audience, tp.audience, 'other')` };
    case "campaign": return { spend: sql`coalesce(c.campaign_name, c.campaign_id)`, lead: sql`coalesce(c.campaign_name, tp.campaign_name, tp.campaign_id, tp.utm_campaign)`, deal: sql`coalesce(c.campaign_name, tp.campaign_name, tp.campaign_id, tp.utm_campaign)` };
    case "adset": return { spend: sql`coalesce(c.adset_name, c.adset_id)`, lead: sql`coalesce(c.adset_name, tp.adset_name, tp.adset_id)`, deal: sql`coalesce(c.adset_name, tp.adset_name, tp.adset_id)` };
    case "ad": return { spend: sql`c.ad_id`, lead: sql`coalesce(c.ad_id, tp.ad_id)`, deal: sql`coalesce(c.ad_id, tp.ad_id)` };
    case "source": return { spend: sql`case c.audience when 'cold' then 'ad_cold' when 'retarget' then 'ad_retarget' when 'lookalike' then 'ad_lookalike' else 'ad_other' end`, lead: sql`tp.inquiry_type::text`, deal: sql`d.inquiry_type::text` };
  }
}

export type MRow = {
  key: string | null; label: string; thumbnail?: string | null; permalink?: string | null; status?: string | null;
  spend: number; impressions: number; clicks: number; reach: number; conversations: number;
  frequency: number | null; ctr: number | null; costPerConversation: number | null;
  adLeads: number; newLeads: number; returningLeads: number;
  deals: number; qualified: number; adQualified: number; bookings: number; adBookings: number; revenue: number; adRevenue: number;
  cpl: number | null; costPerQualified: number | null; costPerBooking: number | null; roas: number | null;
  conversion: number | null;
};

/**
 * Звіт за період. direction - лише цей напрямок («none» - без напрямку). Групування:
 * напрямок / аудиторія (холодна, ретаргет, схожа) / кампанія / група / оголошення (креатив) / джерело звернення.
 */
export async function marketingReport(ex: Executor, from: Date, to: Date, group: MGroup = "direction", direction?: string | null) {
  const rate = await spendRate();
  const k = keys(group);
  const f = from.toISOString(), t = to.toISOString();
  const { dayFrom, dayTo } = days(from, to);
  const dirSpend = direction === "none" ? sql`and c.direction_id is null` : direction ? sql`and c.direction_id = ${direction}::uuid` : sql``;
  const dirLead = direction === "none" ? sql`and coalesce(tp.direction_id, c.direction_id, d.direction_id) is null` : direction ? sql`and coalesce(tp.direction_id, c.direction_id, d.direction_id) = ${direction}::uuid` : sql``;
  const dirDeal = direction === "none" ? sql`and coalesce(d.direction_id, tp.direction_id) is null` : direction ? sql`and coalesce(d.direction_id, tp.direction_id) = ${direction}::uuid` : sql``;

  const spendRows = await ex.execute(sql`select ${k.spend} as key, sum(s.spend)::float as spend, sum(s.impressions)::int as impressions, sum(s.clicks)::int as clicks,
      sum(s.reach)::int as reach, sum(s.conversations)::int as conversations
    from ad_spend_daily s join ad_catalog c on c.ad_id = s.ad_id
    where s.day >= ${dayFrom}::date and s.day <= ${dayTo}::date ${dirSpend} group by 1`) as unknown as { key: string | null; spend: number; impressions: number; clicks: number; reach: number; conversations: number }[];

  // Заявки з реклами: дотики періоду; «нова» - людина раніше в CRM не була
  const leadRows = await ex.execute(sql`select ${k.lead} as key, count(*)::int as leads,
      count(*) filter (where not x.is_ret)::int as new_leads, count(*) filter (where x.is_ret)::int as returning_leads,
      count(distinct x.deal_id) filter (where x.advance_paid_at is not null and x.advance_paid_at >= x.occurred_at - interval '1 day')::int as bookings,
      coalesce(sum(x.revenue) filter (where x.first_for_deal and x.advance_paid_at is not null and x.advance_paid_at >= x.occurred_at - interval '1 day'), 0)::float as revenue
    from (select tp.*, c.direction_id as c_dir, d.advance_paid_at, ${REVENUE} as revenue,
        row_number() over (partition by tp.deal_id, ${k.lead} order by tp.occurred_at) = 1 as first_for_deal,
        exists (select 1 from touchpoints p where p.client_id = tp.client_id and p.occurred_at < tp.occurred_at - interval '1 hour')
          or exists (select 1 from deals o where o.client_id = tp.client_id and o.created_at < tp.occurred_at - interval '1 hour' and o.deleted_at is null)
          or exists (select 1 from bookings ob where ob.client_id = tp.client_id and ob.contract_date < tp.occurred_at::date) as is_ret
      from touchpoints tp
      left join ad_catalog c on c.ad_id = tp.ad_id
      left join deals d on d.id = tp.deal_id
      join clients cl on cl.id = tp.client_id and cl.excluded_at is null and cl.deleted_at is null
      where tp.inquiry_type in ${AD_TYPES} and tp.occurred_at >= ${f}::timestamptz and tp.occurred_at < ${t}::timestamptz
        and (d.id is null or d.deleted_at is null) ${dirLead}) x
    left join ad_catalog c on c.ad_id = x.ad_id
    left join touchpoints tp on tp.id = x.id
    left join deals d on d.id = x.deal_id
    group by 1`) as unknown as { key: string | null; leads: number; new_leads: number; returning_leads: number; bookings: number; revenue: number }[];

  // Звернення (угоди) періоду з будь-якого джерела
  const dealRows = await ex.execute(sql`select ${k.deal} as key, count(*)::int as deals,
      count(*) filter (where ${QUAL})::int as qualified,
      count(*) filter (where d.inquiry_type in ${AD_TYPES} and ${QUAL})::int as ad_qualified,
      count(*) filter (where d.advance_paid_at is not null)::int as bookings,
      coalesce(sum(${REVENUE}) filter (where d.advance_paid_at is not null), 0)::float as revenue
    from deals d
    join clients cl on cl.id = d.client_id and cl.excluded_at is null
    left join touchpoints tp on tp.id = d.first_touchpoint_id
    left join ad_catalog c on c.ad_id = tp.ad_id
    where d.deleted_at is null and d.created_at >= ${f}::timestamptz and d.created_at < ${t}::timestamptz ${dirDeal}
    group by 1`) as unknown as { key: string | null; deals: number; qualified: number; ad_qualified: number; bookings: number; revenue: number }[];

  const map = new Map<string, MRow>();
  const row = (key: string | null) => {
    const id = key ?? "∅";
    let r = map.get(id);
    if (!r) {
      r = { key, label: key ?? "Не визначено", spend: 0, impressions: 0, clicks: 0, reach: 0, conversations: 0, frequency: null, ctr: null, costPerConversation: null, adLeads: 0, newLeads: 0, returningLeads: 0, deals: 0, qualified: 0, adQualified: 0, bookings: 0, adBookings: 0, revenue: 0, adRevenue: 0,
        cpl: null, costPerQualified: null, costPerBooking: null, roas: null, conversion: null };
      map.set(id, r);
    }
    return r;
  };
  for (const s of spendRows) { const r = row(s.key); r.spend += s.spend; r.impressions += s.impressions; r.clicks += s.clicks; r.reach += s.reach; r.conversations += s.conversations; }
  for (const l of leadRows) { const r = row(l.key); r.adLeads += l.leads; r.newLeads += l.new_leads; r.returningLeads += l.returning_leads; r.adBookings += l.bookings; r.adRevenue += l.revenue; }
  for (const d of dealRows) { const r = row(d.key); r.deals += d.deals; r.qualified += d.qualified; r.adQualified += d.ad_qualified; r.bookings += d.bookings; r.revenue += d.revenue; }

  // Підписи: напрямки, оголошення (креатив з картинкою)
  if (group === "direction") {
    const dirs = await ex.execute(sql`select id::text as id, name from directions`) as unknown as { id: string; name: string }[];
    const name = new Map(dirs.map((d) => [d.id, d.name]));
    for (const r of map.values()) if (r.key) r.label = name.get(r.key) ?? r.key;
  }
  if (group === "ad") {
    const ids = [...map.values()].map((r) => r.key).filter((x): x is string => !!x);
    if (ids.length) {
      const ads = await ex.execute(sql`select ad_id, ad_name, thumbnail_url, permalink, status, campaign_name from ad_catalog where ad_id in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`) as unknown as
        { ad_id: string; ad_name: string | null; thumbnail_url: string | null; permalink: string | null; status: string | null; campaign_name: string | null }[];
      const tps = await ex.execute(sql`select distinct on (ad_id) ad_id, ad_title from touchpoints where ad_id in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)}) and ad_title is not null`) as unknown as { ad_id: string; ad_title: string }[];
      for (const r of map.values()) {
        const a = ads.find((x) => x.ad_id === r.key);
        r.label = a?.ad_name ?? tps.find((x) => x.ad_id === r.key)?.ad_title ?? r.key ?? "Не визначено";
        r.thumbnail = a?.thumbnail_url ?? null; r.permalink = a?.permalink ?? null; r.status = a?.status ?? null;
      }
    }
  }
  const out = [...map.values()].map((r) => ({
    ...r, spend: round(r.spend), revenue: round(r.revenue), adRevenue: round(r.adRevenue),
    frequency: r.reach ? round(r.impressions / r.reach) : null,
    ctr: r.impressions ? round((r.clicks / r.impressions) * 100) : null,
    costPerConversation: r.spend && r.conversations ? round(r.spend / r.conversations) : null,
    cpl: r.spend && r.adLeads ? round(r.spend / r.adLeads) : null,
    costPerQualified: r.spend && r.adQualified ? round(r.spend / r.adQualified) : null,
    costPerBooking: r.spend && r.adBookings ? round(r.spend / r.adBookings) : null,
    roas: r.spend ? Math.round((r.adRevenue / (r.spend * rate)) * 100) / 100 : null,
    conversion: r.deals ? Math.round((r.bookings / r.deals) * 1000) / 10 : null,
  }));
  out.sort((a, b) => b.spend - a.spend || b.deals - a.deals || b.adLeads - a.adLeads);
  const total = out.reduce((s, r) => ({
    spend: s.spend + r.spend, impressions: s.impressions + r.impressions, clicks: s.clicks + r.clicks, reach: s.reach + r.reach, conversations: s.conversations + r.conversations,
    adLeads: s.adLeads + r.adLeads, newLeads: s.newLeads + r.newLeads, returningLeads: s.returningLeads + r.returningLeads,
    deals: s.deals + r.deals, qualified: s.qualified + r.qualified, adQualified: s.adQualified + r.adQualified, bookings: s.bookings + r.bookings, revenue: s.revenue + r.revenue,
  }), { spend: 0, impressions: 0, clicks: 0, reach: 0, conversations: 0, adLeads: 0, newLeads: 0, returningLeads: 0, deals: 0, qualified: 0, adQualified: 0, bookings: 0, revenue: 0 });
  // Броні з реклами - без подвійного рахунку, якщо в угоди кілька рекламних дотиків
  const [adTot] = await ex.execute(sql`select count(distinct d.id)::int as bookings, coalesce(sum(${REVENUE}), 0)::float as revenue from deals d
    where d.deleted_at is null and d.advance_paid_at is not null and exists (select 1 from touchpoints tp left join ad_catalog c on c.ad_id = tp.ad_id
      where tp.deal_id = d.id and tp.inquiry_type in ${AD_TYPES} and tp.occurred_at >= ${f}::timestamptz and tp.occurred_at < ${t}::timestamptz
        and d.advance_paid_at >= tp.occurred_at - interval '1 day' ${dirLead})`) as unknown as { bookings: number; revenue: number }[];
  const adBookings = adTot?.bookings ?? 0, adRevenue = round(adTot?.revenue ?? 0);
  // Органіка: підписники, люди з Threads і ті, хто написав сам (без реклами)
  const [org] = await ex.execute(sql`select count(*)::int as deals, count(*) filter (where ${QUAL})::int as qualified,
      count(*) filter (where d.advance_paid_at is not null)::int as bookings,
      count(*) filter (where d.inquiry_type = 'subscription')::int as subscription, count(*) filter (where d.inquiry_type = 'threads')::int as threads,
      coalesce(sum(${REVENUE}) filter (where d.advance_paid_at is not null), 0)::float as revenue
    from deals d join clients cl on cl.id = d.client_id and cl.excluded_at is null
    left join touchpoints tp on tp.id = d.first_touchpoint_id
    where d.deleted_at is null and d.inquiry_type in ('subscription', 'organic', 'threads')
      and d.created_at >= ${f}::timestamptz and d.created_at < ${t}::timestamptz ${dirDeal}`) as unknown as
    { deals: number; qualified: number; bookings: number; subscription: number; threads: number; revenue: number }[];
  const currency = await adCurrency(ex);
  return {
    rate, currency, rows: out,
    organic: { deals: org?.deals ?? 0, qualified: org?.qualified ?? 0, bookings: org?.bookings ?? 0, subscription: org?.subscription ?? 0, threads: org?.threads ?? 0, revenue: round(org?.revenue ?? 0),
      conversion: org?.deals ? Math.round((org.bookings / org.deals) * 1000) / 10 : null },
    total: {
      ...total, spend: round(total.spend), revenue: round(total.revenue), adBookings, adRevenue,
      frequency: total.reach ? round(total.impressions / total.reach) : null,
      ctr: total.impressions ? round((total.clicks / total.impressions) * 100) : null,
      costPerConversation: total.spend && total.conversations ? round(total.spend / total.conversations) : null,
      cpl: total.spend && total.adLeads ? round(total.spend / total.adLeads) : null,
      costPerQualified: total.spend && total.adQualified ? round(total.spend / total.adQualified) : null,
      costPerBooking: total.spend && adBookings ? round(total.spend / adBookings) : null,
      roas: total.spend ? Math.round((adRevenue / (total.spend * rate)) * 100) / 100 : null,
      conversion: total.deals ? Math.round((total.bookings / total.deals) * 1000) / 10 : null,
    },
  };
}

const round = (n: number) => Math.round(n * 100) / 100;

/**
 * Календарні дні періоду. Межі періоду приходять як початок і кінець доби в поясі користувача (або опівночі UTC),
 * тому зсув на 12 год дає правильну дату в будь-якому поясі. Обидві межі включно.
 */
export function days(from: Date, to: Date) {
  return { dayFrom: new Date(from.getTime() + 12 * 3600_000).toISOString().slice(0, 10), dayTo: new Date(to.getTime() - 12 * 3600_000).toISOString().slice(0, 10) };
}

/** Витрати і заявки з реклами по днях за період (для графіка) - два згруповані запити замість запиту на кожен день */
export async function spendTimeline(ex: Executor, from: Date, to: Date, direction?: string | null) {
  const { dayFrom, dayTo } = days(from, to);
  const dir = direction === "none" ? sql`and c.direction_id is null` : direction ? sql`and c.direction_id = ${direction}::uuid` : sql``;
  const dirLead = direction === "none" ? sql`and coalesce(tp.direction_id, c.direction_id, d.direction_id) is null` : direction ? sql`and coalesce(tp.direction_id, c.direction_id, d.direction_id) = ${direction}::uuid` : sql``;
  const spend = await ex.execute(sql`select to_char(s.day, 'YYYY-MM-DD') as day, sum(s.spend)::float as spend from ad_spend_daily s join ad_catalog c on c.ad_id = s.ad_id
    where s.day >= ${dayFrom}::date and s.day <= ${dayTo}::date ${dir} group by 1`) as unknown as { day: string; spend: number }[];
  // Умови ті самі, що в «Заявках» звіту, день - за Києвом: сума стовпчиків дорівнює показнику вгорі
  const leads = await ex.execute(sql`select to_char(tp.occurred_at at time zone ${TZ}::text, 'YYYY-MM-DD') as day, count(*)::int as leads from touchpoints tp
    left join ad_catalog c on c.ad_id = tp.ad_id left join deals d on d.id = tp.deal_id
    join clients cl on cl.id = tp.client_id and cl.excluded_at is null and cl.deleted_at is null
    where tp.inquiry_type in ${AD_TYPES} and tp.occurred_at >= ${from.toISOString()}::timestamptz and tp.occurred_at < ${to.toISOString()}::timestamptz
      and (d.id is null or d.deleted_at is null) ${dirLead} group by 1`) as unknown as { day: string; leads: number }[];
  const sMap = new Map(spend.map((r) => [r.day, r.spend])), lMap = new Map(leads.map((r) => [r.day, r.leads]));
  const out: { day: string; spend: number; leads: number }[] = [];
  for (let d = new Date(`${dayFrom}T00:00:00Z`); d.toISOString().slice(0, 10) <= dayTo && out.length < 800; d = new Date(d.getTime() + 86400_000)) {
    const k = d.toISOString().slice(0, 10);
    out.push({ day: k, spend: round(sMap.get(k) ?? 0), leads: lMap.get(k) ?? 0 });
  }
  return out;
}

/**
 * Історія залучення клієнта (запис 78): кожен дотик з вартістю, нове чи повторне залучення, CAC кожної броні.
 */
export async function clientAcquisition(ex: Executor, clientId: string) {
  const tps = await ex.execute(sql`select tp.id, tp.occurred_at, tp.inquiry_type::text as type, tp.ad_id, coalesce(c.ad_name, tp.ad_title) as ad_name,
      coalesce(c.campaign_name, tp.campaign_name) as campaign, coalesce(c.audience, tp.audience) as audience, dir.name as direction, tp.deal_id,
      c.thumbnail_url,
      case when tp.ad_id is null then null else (
        (select coalesce(sum(s.spend), 0) from ad_spend_daily s where s.ad_id = tp.ad_id and date_trunc('month', s.day) = date_trunc('month', tp.occurred_at))
        / nullif((select count(*) from touchpoints t2 where t2.ad_id = tp.ad_id and t2.inquiry_type in ${AD_TYPES}
            and date_trunc('month', t2.occurred_at) = date_trunc('month', tp.occurred_at)), 0)
      ) end::float as cost
    from touchpoints tp
    left join ad_catalog c on c.ad_id = tp.ad_id
    left join directions dir on dir.id = coalesce(tp.direction_id, c.direction_id)
    where tp.client_id = ${clientId} order by tp.occurred_at`) as unknown as
    { id: string; occurred_at: string; type: string; ad_id: string | null; ad_name: string | null; campaign: string | null; audience: string | null; direction: string | null; deal_id: string | null; thumbnail_url: string | null; cost: number | null }[];
  const deals = await ex.execute(sql`select d.id, d.title, d.created_at, d.advance_paid_at, ${REVENUE}::float as revenue from deals d
    where d.client_id = ${clientId} and d.deleted_at is null order by d.created_at`) as unknown as { id: string; title: string; created_at: string; advance_paid_at: string | null; revenue: number }[];
  const [cl] = await ex.execute(sql`select first_touch_at, created_at from clients where id = ${clientId}`) as unknown as { first_touch_at: string | null; created_at: string }[];
  const firstSeen = tps[0]?.occurred_at ?? cl?.first_touch_at ?? cl?.created_at ?? null;
  const touches = tps.map((t, i) => ({
    id: t.id, at: t.occurred_at, type: t.type, adId: t.ad_id, adName: t.ad_name, campaign: t.campaign, audience: t.audience, direction: t.direction,
    dealId: t.deal_id, thumbnail: t.thumbnail_url, cost: t.cost != null ? round(t.cost) : null,
    returning: i > 0 || (!!firstSeen && new Date(firstSeen).getTime() < new Date(t.occurred_at).getTime() - 3600_000),
  }));
  // CAC броні: усі рекламні дотики від попередньої броні (або від початку) до авансу цієї
  let prev = 0;
  const bookings = deals.filter((d) => d.advance_paid_at).sort((a, b) => a.advance_paid_at!.localeCompare(b.advance_paid_at!)).map((d) => {
    const until = new Date(d.advance_paid_at!).getTime() + 86400_000;
    const used = touches.filter((x) => { const at = new Date(x.at).getTime(); return at >= prev && at <= until && x.cost != null; });
    prev = until;
    return { dealId: d.id, title: d.title, advanceAt: d.advance_paid_at, revenue: round(d.revenue), cac: round(used.reduce((s, x) => s + (x.cost ?? 0), 0)), touches: used.length };
  });
  return { firstSeen, touches, bookings, totalCost: round(touches.reduce((s, x) => s + (x.cost ?? 0), 0)) };
}

const reachCache = new Map<string, { at: number; v: { reach: number; frequency: number } | null }>();

/**
 * Унікальне охоплення і частота за період (запис 111) - окремим запитом після звіту, щоб не гальмувати сторінку.
 * Точне значення Meta є для кампанії, групи, оголошення і для всього кабінету; для напрямку чи аудиторії
 * охоплення кількох кампаній не складається - там показуємо суму денних охоплень (позначка «≈»).
 * Повертає key → {reach, frequency}; «__total» - увесь кабінет (сума по кабінетах, якщо їх кілька).
 */
export async function periodReach(ex: Executor, from: Date, to: Date, group: MGroup, keysWanted: string[]) {
  if (!(await getSecret("ZERNIO_API_KEY"))) return {};
  const { dayFrom, dayTo } = days(from, to);
  const col = group === "campaign" ? "coalesce(c.campaign_name, c.campaign_id)" : group === "adset" ? "coalesce(c.adset_name, c.adset_id)" : group === "ad" ? "c.ad_id" : null;
  const idCol = group === "campaign" ? "c.campaign_id" : group === "adset" ? "c.adset_id" : "c.ad_id";
  type Obj = { key: string; account: string; object: string; level: "campaign" | "adset" | "ad" | "account" };
  const objs: Obj[] = [];
  const accs = await ex.execute(sql`select distinct c.zernio_account_id as account, c.ad_account_id as act from ad_catalog c join ad_spend_daily s on s.ad_id = c.ad_id
    where s.day >= ${dayFrom}::date and s.day <= ${dayTo}::date and c.zernio_account_id is not null and c.ad_account_id is not null`) as unknown as { account: string; act: string }[];
  for (const a of accs) objs.push({ key: "__total", account: a.account, object: a.act.startsWith("act_") ? a.act : `act_${a.act}`, level: "account" });
  if (col && keysWanted.length) {
    const rows = await ex.execute(sql`select distinct ${sql.raw(col)} as key, c.zernio_account_id as account, ${sql.raw(idCol)} as object from ad_catalog c join ad_spend_daily s on s.ad_id = c.ad_id
      where s.day >= ${dayFrom}::date and s.day <= ${dayTo}::date and c.zernio_account_id is not null and ${sql.raw(idCol)} is not null
        and ${sql.raw(col)} in (${sql.join(keysWanted.slice(0, 40).map((k) => sql`${k}`), sql`, `)})`) as unknown as { key: string; account: string; object: string }[];
    for (const r of rows) objs.push({ ...r, level: group as "campaign" | "adset" | "ad" });
  }
  const out: Record<string, { reach: number; frequency: number; exact: boolean }> = {};
  const impressions: Record<string, number> = {};
  await Promise.all(objs.slice(0, 60).map(async (o) => {
    const ck = `${o.account}|${o.object}|${dayFrom}|${dayTo}`;
    let hit = reachCache.get(ck);
    if (!hit || Date.now() - hit.at > 3 * 3600_000) {
      const r = await remote.zernioInsights(o.account, o.object, o.level, dayFrom, dayTo).catch(() => null);
      hit = { at: Date.now(), v: r ? { reach: r.reach, frequency: r.frequency || (r.reach ? r.impressions / r.reach : 0) } : null };
      reachCache.set(ck, hit);
      if (reachCache.size > 2000) reachCache.delete(reachCache.keys().next().value!);
    }
    if (!hit.v || !hit.v.reach) return;
    const cur = out[o.key];
    const imp = hit.v.reach * hit.v.frequency;
    if (!cur) { out[o.key] = { reach: hit.v.reach, frequency: round(hit.v.frequency), exact: true }; impressions[o.key] = imp; return; }
    // Кілька кабінетів / однакові назви - складаємо, частота зважена
    cur.reach += hit.v.reach; impressions[o.key]! += imp; cur.frequency = round(impressions[o.key]! / cur.reach); cur.exact = false;
  }));
  return out;
}
