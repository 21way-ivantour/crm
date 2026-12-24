/**
 * Єдиний рушій фільтрів для угод, клієнтів, аналітики, дашборда і кластерів (Журнал правок, рішення 8).
 * Дати приходять повними мітками часу (початок і кінець дня рахує браузер у часовому поясі користувача).
 */
import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { schema } from "../db/client";
import { normalizePhone } from "../lib/contacts";

const list = z.array(z.string()).optional();
export const filterSchema = z.object({
  q: z.string().optional(),
  pipelineCode: z.string().optional(),
  stageIds: list,
  responsibleUserIds: list,
  inquiryTypes: list,
  directionIds: list,
  tagCodes: list,
  status: z.array(z.enum(["open", "won", "lost"])).optional(),
  /** Дата створення угоди */
  createdFrom: z.string().optional(),
  createdTo: z.string().optional(),
  /** Дата переписки: у діапазоні було хоча б одне повідомлення */
  msgFrom: z.string().optional(),
  msgTo: z.string().optional(),
  msgClientOnly: z.boolean().optional(),
  utmSource: z.string().optional(),
  utmMedium: z.string().optional(),
  utmCampaign: z.string().optional(),
  campaign: z.string().optional(),
  geo: z.string().optional(),
  platforms: list,
  /** Наші акаунти, де була переписка: Instagram IvanTour і Instagram 21 WAY - окремо (запис 145) */
  accountIds: list,
  unreadOnly: z.boolean().optional(),
  departureId: z.string().optional(),
  /** Показати лише контакти «Поза воронкою» */
  excludedOnly: z.boolean().optional(),
  /** Лише клієнти, що сплатили аванс (розділ «Клієнти», запис 33) */
  customersOnly: z.boolean().optional(),
  /** Клієнт написав останнім і чекає відповіді */
  waitingOnly: z.boolean().optional(),
  /** Лише люди із зірочкою того, хто дивиться (запис 147). Умову додає дошка - вона знає користувача */
  starred: z.boolean().optional(),
  /**
   * Швидкий фільтр переписки (запис 105): today / yesterday - клієнт писав сьогодні / вчора (за київським часом);
   * 5d / 7d / 14d / 30d - була переписка (будь-хто писав) за останні N днів
   */
  activity: z.enum(["today", "yesterday", "5d", "7d", "14d", "30d"]).optional(),
});
export type Filter = z.infer<typeof filterSchema>;

/** Фільтр з рядка запиту: ?f=<json> */
export function parseFilter(raw: string | undefined | null): Filter {
  if (!raw) return {};
  try { return filterSchema.parse(JSON.parse(raw)); } catch { return {}; }
}

/** Часовий пояс для «сьогодні» і «вчора» - як у менеджерів (Київ / Кишинів - однаковий зсув) */
const ACTIVITY_TZ = "Europe/Kyiv";
const ts = (v: string) => sql`${new Date(v).toISOString()}::timestamptz`;
const nonEmpty = (a?: string[]) => (a && a.length ? a : null);
const inList = (vals: string[]) => sql.join(vals.map((v) => sql`${v}`), sql`, `);

/** Умови на рівні угоди (таблиця deals) */
export function dealLevel(f: Filter, opts: { withResponsible?: boolean } = { withResponsible: true }): SQL[] {
  const out: SQL[] = [];
  const D = schema.deals;
  if (f.pipelineCode) out.push(sql`${D.pipelineId} = (select id from pipelines where code = ${f.pipelineCode})`);
  if (nonEmpty(f.stageIds)) out.push(sql`${D.stageId} in (${inList(f.stageIds!)})`);
  if (opts.withResponsible && nonEmpty(f.responsibleUserIds)) out.push(sql`${D.responsibleUserId} in (${inList(f.responsibleUserIds!)})`);
  if (nonEmpty(f.inquiryTypes)) out.push(sql`${D.inquiryType}::text in (${inList(f.inquiryTypes!)})`);
  if (nonEmpty(f.directionIds)) {
    const none = f.directionIds!.includes("none");
    const ids = f.directionIds!.filter((x) => x !== "none");
    out.push(sql`(${ids.length ? sql`${D.directionId} in (${inList(ids)})` : sql`false`}${none ? sql` or ${D.directionId} is null` : sql``})`);
  }
  if (nonEmpty(f.status)) out.push(sql`${D.status}::text in (${inList(f.status!)})`);
  if (f.createdFrom) out.push(sql`${D.createdAt} >= ${ts(f.createdFrom)}`);
  if (f.createdTo) out.push(sql`${D.createdAt} <= ${ts(f.createdTo)}`);
  if (f.unreadOnly) out.push(sql`${D.unreadCount} > 0`);
  // «Дякую» і смайлики відповіді не чекають (запис 133), відповідь в іншому месенджері - теж відповідь
  if (f.waitingOnly) out.push(sql`${D.askedAt} is not null`);
  if (f.departureId) out.push(sql`${D.departureId} = ${f.departureId}`);
  const tp: SQL[] = [];
  if (f.utmSource) tp.push(sql`tp.utm_source ilike ${"%" + f.utmSource + "%"}`);
  if (f.utmMedium) tp.push(sql`tp.utm_medium ilike ${"%" + f.utmMedium + "%"}`);
  if (f.utmCampaign) tp.push(sql`tp.utm_campaign ilike ${"%" + f.utmCampaign + "%"}`);
  if (f.campaign) tp.push(sql`coalesce(tp.campaign_name, tp.campaign_id, '') ilike ${"%" + f.campaign + "%"}`);
  if (f.geo) tp.push(sql`tp.geo ilike ${f.geo}`);
  if (tp.length) out.push(sql`exists (select 1 from touchpoints tp where (tp.deal_id = ${D.id} or tp.id = ${D.firstTouchpointId}) and ${sql.join(tp, sql` and `)})`);
  return out;
}

/** Умови на рівні клієнта (таблиця clients) */
export function clientLevel(f: Filter, opts: { responsibleOnClient?: boolean } = {}): SQL[] {
  const out: SQL[] = [];
  const C = schema.clients;
  out.push(f.excludedOnly ? sql`${C.excludedAt} is not null` : sql`${C.excludedAt} is null`);
  if (f.customersOnly) out.push(sql`${C.customerSince} is not null`);
  const term = f.q?.trim();
  if (term) {
    const phone = normalizePhone(term);
    const like = `%${term}%`;
    out.push(sql`(${C.displayName} ilike ${like}
      or exists (select 1 from client_contacts cc where cc.client_id = ${C.id} and (cc.value = ${phone ?? term.toLowerCase()} or cc.value ilike ${like}))
      or exists (select 1 from channel_identities ci where ci.client_id = ${C.id} and coalesce(ci.username, ci.folder_name) ilike ${term.replace(/^@/, "") + "%"}))`);
  }
  if (opts.responsibleOnClient && nonEmpty(f.responsibleUserIds)) out.push(sql`${C.responsibleUserId} in (${inList(f.responsibleUserIds!)})`);
  if (nonEmpty(f.tagCodes)) {
    const codes = inList(f.tagCodes!);
    out.push(sql`(exists (select 1 from client_tags ct join tags t on t.id = ct.tag_id where ct.client_id = ${C.id} and t.code in (${codes}))
      or exists (select 1 from deal_tags dt join tags t on t.id = dt.tag_id join deals dd on dd.id = dt.deal_id where dd.client_id = ${C.id} and dd.deleted_at is null and t.code in (${codes})))`);
  }
  if (f.msgFrom || f.msgTo) {
    const m: SQL[] = [sql`m.client_id = ${C.id}`];
    if (f.msgFrom) m.push(sql`m.sent_at >= ${ts(f.msgFrom)}`);
    if (f.msgTo) m.push(sql`m.sent_at <= ${ts(f.msgTo)}`);
    if (f.msgClientOnly) m.push(sql`m.direction = 'in'`);
    out.push(sql`exists (select 1 from messages m where ${sql.join(m, sql` and `)})`);
  }
  if (f.activity === "today" || f.activity === "yesterday") {
    const back = f.activity === "today" ? 0 : 1;
    out.push(sql`exists (select 1 from messages m where m.client_id = ${C.id} and m.direction = 'in'
      and m.sent_at >= (date_trunc('day', now() at time zone ${ACTIVITY_TZ}::text) - ${back}::int * interval '1 day') at time zone ${ACTIVITY_TZ}::text
      and m.sent_at < (date_trunc('day', now() at time zone ${ACTIVITY_TZ}::text) - ${back - 1}::int * interval '1 day') at time zone ${ACTIVITY_TZ}::text)`);
  } else if (f.activity) {
    const days = Number(f.activity.replace("d", ""));
    out.push(sql`exists (select 1 from messages m where m.client_id = ${C.id} and m.sent_at >= now() - ${days}::int * interval '1 day')`);
  }
  if (nonEmpty(f.platforms)) {
    out.push(sql`exists (select 1 from conversations cv join channel_accounts ca on ca.id = cv.channel_account_id where cv.client_id = ${C.id} and ca.platform::text in (${inList(f.platforms!)}))`);
  }
  if (nonEmpty(f.accountIds)) {
    out.push(sql`exists (select 1 from conversations cv where cv.client_id = ${C.id} and cv.last_message_at is not null and cv.channel_account_id::text in (${inList(f.accountIds!)}))`);
  }
  return out;
}

const DEAL_KEYS: (keyof Filter)[] = ["pipelineCode", "stageIds", "inquiryTypes", "directionIds", "status", "createdFrom", "createdTo", "unreadOnly", "waitingOnly", "departureId", "utmSource", "utmMedium", "utmCampaign", "campaign", "geo"];

/** Для списку клієнтів і кластерів: умови по угодах загортаються в «є угода, що…» */
export function clientFilterConds(f: Filter, opts: { customersDefault?: boolean } = {}): SQL[] {
  // Розділ «Клієнти» - типово лише ті, хто сплатив аванс (запис 33); кластери - усі люди, і ліди теж (запис 115);
  // «Поза воронкою» показуються всі такі контакти
  const customersDefault = opts.customersDefault ?? true;
  const out = clientLevel({ ...f, customersOnly: f.customersOnly ?? (customersDefault && !f.excludedOnly) }, { responsibleOnClient: true });
  const hasDeal = DEAL_KEYS.some((k) => { const v = f[k]; return Array.isArray(v) ? v.length > 0 : !!v; });
  if (hasDeal) {
    const d = dealLevel(f, { withResponsible: false });
    out.push(sql`exists (select 1 from deals where deals.client_id = ${schema.clients.id} and deals.deleted_at is null and ${sql.join(d, sql` and `)})`);
  }
  return out;
}

/** Для угод: угода + її клієнт (таблиця clients приєднана) */
export function dealFilterConds(f: Filter): SQL[] {
  return [...dealLevel(f), ...clientLevel(f)];
}
