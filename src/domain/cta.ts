/**
 * Заготовлені повідомлення реклами «Написати в Direct» (записи 83-84). Людина натискає кнопку в оголошенні - і нам у Direct
 * приходить заготовлений текст. Meta при цьому часто не передає, що це реклама, тож такі переписки виглядали «Органікою».
 * Тексти - з таблиці Михаила (cta-реклама.xlsx у файлах проєкту). Нова кампанія = новий рядок у CTA нижче.
 */
import { and, asc, eq, sql } from "drizzle-orm";
import { schema, type Executor } from "../db/client";
import { loadDirections, matchDirection, tagForInquiry, type Audience, type Referral } from "./touchpoints";
import { tagDeal } from "./deals";

type Cta = { campaign: string; retarget: boolean; greeting: string; questions: { text: string; direction: string | null }[] };

const q = (text: string, direction: string | null) => ({ text, direction });
export const CTA: Cta[] = [
  { campaign: "Велика Ісландія 09.03.2026", retarget: false, greeting: "Мрієте побачити Велику Ісландію? Край, де земля дихає вулканами, а небо торкається північного сяйва?🌋🌠 Пишіть, надішлемо вам усі деталі подорожі!✈️",
    questions: [q("Хочу дізнатися більше про тур \"Велика Ісландія\"", "Велика Ісландія"), q("Хочу забронювати місце в турі \"Велика Ісландія\"", "Велика Ісландія")] },
  { campaign: "Азори 27.05.2026", retarget: false, greeting: "Вітаю! Готові відкрити для себе наймовірну красу Азорських островів?🌋 Пишіть, надішлемо вам усі деталі подорожі!✈️",
    questions: [q("Хочу дізнатися більше про подорож на Азори", "Азори"), q("Хочу забронювати місце в подорожі на Азори", "Азори")] },
  { campaign: "Азори 11.06.2026 — Європа", retarget: false, greeting: "Вітаю! Готові відкрити для себе наймовірну красу Азорських островів?🌋 Пишіть, надішлемо вам усі деталі подорожі!✈️",
    questions: [q("Хочу дізнатися більше про подорож на Азори", "Азори"), q("Хочу забронювати місце в подорожі на Азори", "Азори")] },
  { campaign: "Мадейра НР 13.06.2026", retarget: false, greeting: "Вітаю! Готові зустріти Новий рік на Мадейрі? 🏝️ Пишіть нам — надішлемо усі деталі святкової подорожі 🌍 Не втратьте шанс розпочати 2027 з незабутніх пригод!",
    questions: [q("Хочу дізнатися більше про новорічну подорож на Мадейру", "Мадейра"), q("Хочу забронювати місце в новорічній подорожі на Мадейру", "Мадейра")] },
  { campaign: "Н. Зеландія 13.06.2026", retarget: false, greeting: "Вітаю! Готові приєднатися до нашої неймовірної подорожі до Нової Зеландії?🇳🇿 Пишіть, надішлемо вам усі деталі подорожі⛵ Не втратьте шанс на незабутні пригоди!🌍",
    questions: [q("Хочу дізнатися більше про подорож у Н. Зеландію", "Нова Зеландія"), q("Хочу забронювати місце в Н. Зеландію", "Нова Зеландія"), q("Хочу дізнатися про інші подорожі", null)] },
  { campaign: "Доломіти 24.06.2026", retarget: false, greeting: "Мрієте побачити найкрасивіші гори Європи та та наповнитись енергією природи?🏔 Пишіть, надішлемо вам усі деталі подорожі в Доломіти!✈️",
    questions: [q("Хочу дізнатися більше про подорож в Доломіти", "Доломіти"), q("Хочу забронювати місце в подорожі в Доломіти", "Доломіти")] },
  { campaign: "Доломіти 24.06.2026 — Європа", retarget: false, greeting: "Відкрийте для себе неймовірні краєвиди Доломітів! ⛰️ Залиште повідомлення, і ми надішлемо всю інформацію про подорож 📩",
    questions: [q("Хочу приєднатися до туру в Доломіти", "Доломіти"), q("Як забронювати місце в Доломіти?", "Доломіти")] },
  { campaign: "Японія 01.07.2026", retarget: false, greeting: "Мрієте побачити Токіо, цвітіння сакури, стародавні храми Кіото та легендарну гору Фудзі? Напишіть нам — надішлемо програму подорожі Японією, усі деталі та вартість✈️",
    questions: [q("Хочу дізнатися більше про подорож до Японії", "Японія"), q("Хочу забронювати місце в подорожі до Японії", "Японія")] },
  { campaign: "Перу 01.07.2026", retarget: false, greeting: "Мрієте побачити Мачу-Пікчу, Священну долину інків, Куско та неймовірні Анди? 🇵🇪 Напишіть нам — надішлемо програму подорожі Перу, усі деталі та вартість✈️",
    questions: [q("Хочу дізнатися більше про подорож до Перу", "Перу"), q("Хочу забронювати місце в подорожі до Перу", "Перу")] },
  { campaign: "Ісландія 01.07.2026 — Кити", retarget: false, greeting: "Мрієте відчути силу природи та справжній спокій?🌋🌠 Пишіть, надішлемо вам усі деталі подорожі в Ісландію!✈️",
    questions: [q("Хочу дізнатися більше про тур в Ісландію", "Ісландія (Кити)"), q("Хочу забронювати місце в Ісландію", "Ісландія (Кити)")] },
  { campaign: "Ісландія 01.07.2026 — Сяйво", retarget: false, greeting: "Мрієте побачити край, де земля дихає вулканами, а небо торкається північного сяйва?🌋🌠 Пишіть, надішлемо вам усі деталі подорожі!✈️",
    questions: [q("Хочу дізнатися деталі туру в Ісландію", "Ісландія (Сяйво)"), q("Хочу забронювати місце в турі в Ісландію", "Ісландія (Сяйво)")] },
  { campaign: "Азори - Мадейра 14.07.2026", retarget: false, greeting: "Раді вітати вас на сторінці IvanTour! Який напрямок вас цікавить?",
    questions: [q("Хочу дізнатися більше про подорож на Мадейру", "Мадейра"), q("Хочу дізнатися більше про подорож на Азори", "Азори")] },
  { campaign: "Ісландія (2 програми) 14.07.2026", retarget: false, greeting: "Раді вітати вас на сторінці IvanTour! Який напрямок вас цікавить?",
    questions: [q("Ісландія. Навколо острова з китами", "Ісландія (Кити)"), q("Ісландія. У пошуках сяйва", "Ісландія (Сяйво)")] },
  { campaign: "Ірландія - Норвегія 14.07.2026", retarget: false, greeting: "Раді вітати вас на сторінці IvanTour! Який напрямок вас цікавить?",
    questions: [q("Хочу дізнатися більше про подорож до Ірландії", "Ірландія"), q("Хочу дізнатися більше про подорож до Норвегії", "Норвегія")] },
  { campaign: "Маврикій / Ретаргет / DM", retarget: true, greeting: "Мрієте побачити Маврикій не лише з пляжу, а й поплавати з китами, побачити знаменитий «підводний водоспад» та пролетіти над островом на гідроплані? 🇲🇺🌴 Напишіть нам — надішлемо програму подорожі, усі деталі та вартість ✈️",
    questions: [q("Хочу дізнатися більше про подорож на Маврикій", "Маврикій"), q("Хочу забронювати місце в подорожі на Маврикій", "Маврикій")] },
  { campaign: "Мадейра НР / Ретаргет / DM", retarget: true, greeting: "Вітаю! Готові зустріти Новий рік на Мадейрі?🏝️ Пишіть нам — надішлемо усі деталі святкової подорожі🌍 Не втратьте шанс розпочати 2027 з незабутніх пригод!",
    questions: [q("Хочу дізнатися більше про новорічну подорож на Мадейру", "Мадейра"), q("Хочу забронювати місце в новорічній подорожі на Мадейру", "Мадейра")] },
  { campaign: "ПАР НР / Ретаргет / DM", retarget: true, greeting: "Привіт!🌍 Готові до новорічних пригод у Південній Африці?🦁 А пролетіти мальовничу красу на гелікоптері?🚁 Залиште своє запитання тут, і я допоможу вам наблизитися до незабутніх сафарі, пляжів та пригод, які змінять ваше життя!✈️",
    questions: [q("Хочу дізнатися більше про новорічну подорож до Південної Африки", "Південна Африка"), q("Відправте мені новорічну програму по Південній Африці", "Південна Африка")] },
  { campaign: "Нова Зеландія / Ретаргет / DM", retarget: true, greeting: "Вітаю! Готові приєднатися до нашої неймовірної подорожі до Нової Зеландії?🇳🇿 Пишіть, надішлемо вам усі деталі подорожі⛵ Не втратьте шанс на незабутні пригоди!🌍",
    questions: [q("Хочу дізнатися більше про подорож у Н. Зеландію", "Нова Зеландія"), q("Хочу забронювати місце в Н. Зеландію", "Нова Зеландія")] },
  { campaign: "Ісландія НР / Ретаргет / DM", retarget: true, greeting: "Мрієте зустріти Новий рік у країні льодовиків, водоспадів, вулканів та неймовірних зимових пейзажів?🌋 Пишіть, надішлемо вам усі деталі подорожі!✈️",
    questions: [q("Хочу дізнатися деталі новорічного туру в Ісландію", "Ісландія"), q("Хочу забронювати місце в новорічному турі в Ісландію", "Ісландія")] },
];

/** Порівняння без регістру, лапок, емодзі, розділових знаків і пробілів */
export function normCta(s: string | null | undefined): string {
  return (s ?? "").toLowerCase().replace(/[ʼ'’`]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

type Match = { campaigns: string[]; retarget: boolean | null; direction: string | null };
let index: Map<string, Match> | null = null;
function ctaIndex() {
  if (index) return index;
  index = new Map();
  for (const c of CTA) for (const qq of c.questions) {
    const k = normCta(qq.text);
    const m = index.get(k);
    if (!m) index.set(k, { campaigns: [c.campaign], retarget: c.retarget, direction: qq.direction });
    else {
      m.campaigns.push(c.campaign);
      if (m.retarget !== c.retarget) m.retarget = null; // той самий текст у холодній і ретаргет-кампанії
      if (m.direction !== qq.direction) m.direction = m.direction ?? qq.direction;
    }
  }
  return index;
}

/** Повідомлення клієнта - заготовлений текст реклами? Точний збіг або текст починається з нього (людина дописала своє) */
export function matchCta(text: string | null | undefined): Match | null {
  const n = normCta(text);
  if (n.length < 10) return null;
  const idx = ctaIndex();
  const exact = idx.get(n);
  if (exact) return exact;
  for (const [k, m] of idx) if (n.startsWith(k) && n.length - k.length < 200) return m;
  return null;
}

async function directionIdFor(ex: Executor, name: string | null) {
  if (!name) return null;
  const list = await loadDirections(ex);
  return list.find((d) => d.name.toLowerCase() === name.toLowerCase())?.id ?? matchDirection(name, list);
}

/** Чи була людина в CRM раніше (для текстів, однакових у холодній і ретаргет-кампанії) */
async function wasKnown(ex: Executor, clientId: string, at: Date) {
  const r = await ex.execute(sql`select exists (select 1 from messages where client_id = ${clientId} and sent_at < ${new Date(at.getTime() - 86400_000).toISOString()}::timestamptz)
      or exists (select 1 from deals where client_id = ${clientId} and deleted_at is null and created_at < ${new Date(at.getTime() - 86400_000).toISOString()}::timestamptz) as known`) as unknown as { known: boolean }[];
  return !!r[0]?.known;
}

/**
 * Перехід з реклами за заготовленим текстом → рекламне джерело (як від Meta): кампанія, аудиторія, напрямок.
 * Використовується і для нових повідомлень, і для старих переписок.
 */
export async function ctaReferral(ex: Executor, clientId: string | null, text: string | null | undefined, at: Date): Promise<Referral | null> {
  const m = matchCta(text);
  if (!m) return null;
  const retarget = m.retarget ?? (clientId ? await wasKnown(ex, clientId, at) : false);
  const audience: Audience = retarget ? "retarget" : "cold";
  const campaign = m.campaigns.length === 1 ? m.campaigns[0]! : (m.campaigns.find((c) => /Ретаргет/i.test(c) === retarget) ?? m.campaigns[0]!);
  return { source: "ADS_CTA", campaignName: campaign, adTitle: text?.slice(0, 200) ?? null, raw: { cta: { audience, directionId: await directionIdFor(ex, m.direction) } } };
}

const AD_TYPES = ["ad_cold", "ad_retarget", "ad_lookalike", "ad_other"];

/**
 * Старі переписки (запис 83-84): кожне повідомлення клієнта з заготовленим текстом стає рекламним дотиком угоди,
 * «Органіка» / «Менеджер написав першим» такої угоди - рекламою, а угода без напрямку отримує напрямок.
 * Порціями; оброблені повідомлення позначаються meta.cta, щоб не повторювати.
 */
export async function runCtaBackfill(ex: Executor, limit = 300) {
  const rows = await ex.execute(sql`select m.id, m.client_id, m.sent_at, m.text, m.conversation_id from messages m
    join conversations c on c.id = m.conversation_id and c.kind = 'direct'
    where m.direction = 'in' and m.client_id is not null and (m.meta->>'cta') is null and (m.meta->>'dupOf') is null
      and (m.text ilike 'хочу%' or m.text ilike 'як забронювати%' or m.text ilike 'ісландія.%' or m.text ilike 'відправте мені%')
    order by m.sent_at limit ${limit}`) as unknown as { id: string; client_id: string; sent_at: string; text: string; conversation_id: string }[];
  let applied = 0;
  for (const r of rows) {
    const at = new Date(r.sent_at);
    const ref = await ctaReferral(ex, r.client_id, r.text, at);
    await ex.execute(sql`update messages set meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object('cta', ${ref?.campaignName ?? "-"}::text) where id = ${r.id}`);
    if (!ref) continue;
    if (await applyCtaToHistory(ex, r.client_id, at, ref)) applied++;
  }
  return { checked: rows.length, applied };
}

async function applyCtaToHistory(ex: Executor, clientId: string, at: Date, ref: Referral) {
  const cta = (ref.raw as { cta: { audience: Audience; directionId: string | null } }).cta;
  const type = cta.audience === "retarget" ? "ad_retarget" : "ad_cold";
  const lo = new Date(at.getTime() - 86400_000).toISOString(), hi = new Date(at.getTime() + 86400_000).toISOString();
  // Угода цього звернення: створена поруч у часі або відкрита на той момент
  const [deal] = await ex.execute(sql`select id, inquiry_type::text as inquiry_type, direction_id, first_touchpoint_id from deals
    where client_id = ${clientId} and deleted_at is null and (
      created_at between ${lo}::timestamptz and ${new Date(at.getTime() + 2 * 86400_000).toISOString()}::timestamptz
      or (created_at <= ${at.toISOString()}::timestamptz and (closed_at is null or closed_at >= ${at.toISOString()}::timestamptz)))
    order by abs(extract(epoch from created_at - ${at.toISOString()}::timestamptz)) limit 1`) as unknown as
    { id: string; inquiry_type: string | null; direction_id: string | null; first_touchpoint_id: string | null }[];
  // Уже є рекламний дотик поруч (Meta передала оголошення) - лише напрямок угоді
  const near = await ex.query.touchpoints.findFirst({
    where: and(eq(schema.touchpoints.clientId, clientId), sql`${schema.touchpoints.inquiryType} in ('ad_cold','ad_retarget','ad_lookalike','ad_other')`,
      sql`${schema.touchpoints.occurredAt} between ${lo}::timestamptz and ${hi}::timestamptz`),
  });
  if (deal && !deal.direction_id && cta.directionId) await ex.update(schema.deals).set({ directionId: cta.directionId }).where(eq(schema.deals.id, deal.id));
  if (near) return false;
  // Перший дотик угоди поруч у часі і він «органіка» / «менеджер першим» / «повторне» - це насправді реклама
  const first = deal?.first_touchpoint_id ? await ex.query.touchpoints.findFirst({ where: eq(schema.touchpoints.id, deal.first_touchpoint_id) }) : undefined;
  const fields = { inquiryType: type as "ad_cold", audience: cta.audience, campaignName: ref.campaignName ?? null, adTitle: ref.adTitle ?? null, adSource: "ADS_CTA", directionId: cta.directionId };
  if (deal && first && !AD_TYPES.includes(first.inquiryType) && Math.abs(first.occurredAt.getTime() - at.getTime()) < 2 * 86400_000) {
    await ex.update(schema.touchpoints).set({ ...fields, directionId: first.directionId ?? cta.directionId }).where(eq(schema.touchpoints.id, first.id));
    if (deal.inquiry_type && ["organic", "outbound", "repeat", "comment"].includes(deal.inquiry_type)) {
      await ex.update(schema.deals).set({ inquiryType: type as "ad_cold" }).where(eq(schema.deals.id, deal.id));
      const old = await ex.select({ id: schema.tags.id }).from(schema.tags).where(sql`${schema.tags.code} in ('organic','outbound')`);
      if (old.length) await ex.delete(schema.dealTags).where(and(eq(schema.dealTags.dealId, deal.id), sql`${schema.dealTags.tagId} in (${sql.join(old.map((o) => sql`${o.id}`), sql`, `)})`));
    }
    const tag = tagForInquiry(type as "ad_cold");
    if (tag) await tagDeal(ex, deal.id, tag);
    return true;
  }
  // Інакше - окремий рекламний дотик (повторне залучення людини, яка вже була в CRM)
  const [conv] = await ex.select({ accountId: schema.conversations.channelAccountId }).from(schema.conversations)
    .where(eq(schema.conversations.clientId, clientId)).orderBy(asc(schema.conversations.createdAt)).limit(1);
  await ex.insert(schema.touchpoints).values({ clientId, dealId: deal?.id ?? null, occurredAt: at, channelAccountId: conv?.accountId ?? null, ...fields });
  if (deal) { const tag = tagForInquiry(type as "ad_cold"); if (tag) await tagDeal(ex, deal.id, tag); }
  return true;
}

/**
 * Угоди без напрямку (запис 84): напрямок з виїзду угоди, інакше з перших повідомлень клієнта, якщо всі вони
 * вказують на один напрямок («цікавить Ісландія»). Порціями; перевірені угоди позначаються customFields.dirChecked.
 */
export async function runDirectionBackfill(ex: Executor, limit = 200) {
  const deals = await ex.execute(sql`select d.id, d.client_id, d.created_at, d.departure_id from deals d
    where d.deleted_at is null and d.direction_id is null and coalesce(d.custom_fields->>'dirChecked', '') = '' and d.created_at < now() - interval '1 hour'
    order by d.created_at desc limit ${limit}`) as unknown as { id: string; client_id: string; created_at: string; departure_id: string | null }[];
  if (!deals.length) return { checked: 0, set: 0 };
  const directions = await loadDirections(ex);
  let set = 0;
  for (const d of deals) {
    let dir: string | null = null;
    if (d.departure_id) {
      const [dep] = await ex.select({ directionId: schema.departures.directionId }).from(schema.departures).where(eq(schema.departures.id, d.departure_id));
      dir = dep?.directionId ?? null;
    }
    if (!dir) {
      const from = new Date(new Date(d.created_at).getTime() - 2 * 86400_000).toISOString();
      const msgs = await ex.execute(sql`select text from messages where client_id = ${d.client_id} and direction = 'in' and text is not null
        and (meta->>'dupOf') is null and sent_at >= ${from}::timestamptz order by sent_at limit 15`) as unknown as { text: string }[];
      const found = new Set<string>();
      for (const m of msgs) {
        const cta = matchCta(m.text);
        const id = cta?.direction ? await directionIdFor(ex, cta.direction) : matchDirection(m.text, directions);
        if (id) found.add(id);
      }
      if (found.size === 1) dir = [...found][0]!;
    }
    await ex.execute(sql`update deals set custom_fields = coalesce(custom_fields, '{}'::jsonb) || '{"dirChecked": true}'::jsonb
      ${dir ? sql`, direction_id = ${dir}` : sql``} where id = ${d.id}`);
    if (dir) set++;
  }
  return { checked: deals.length, set };
}
