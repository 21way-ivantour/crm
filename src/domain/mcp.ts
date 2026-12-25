/**
 * Коннектор CRM для Claude (запис 117): сервер MCP (JSON-RPC 2.0 поверх HTTP POST, «Streamable HTTP» без потоку).
 * Лише читання. Нейромережа має повний доступ до даних CRM, включно з перепискою всіх каналів (рішення власника 19.12.2026).
 * Ключ - у адресі коннектора (налаштування MCP_TOKEN на «Інтеграціях»).
 */
import { DEFAULT_ROLES, permissionsSchema } from "../lib/permissions";
import { backupState } from "./backup";
import { webhookState } from "./webhookMove";
import { duplicatesState } from "./dupStats";
import { namesakesState } from "./namesakes";
import { inviteList } from "./invite";
import { todayData } from "./today";
import { guideStats } from "./guides";
import { sql } from "drizzle-orm";
import type { Executor } from "../db/client";
import { kyivDay } from "../lib/kyiv";
import { departureStatus } from "../lib/zones";
import { clientPath } from "./analytics";
import { departureMoney, lastSheetImport } from "./bookings";
import { kommoLeadsOf } from "./clients";
import { kommoPeopleStatus } from "./kommoPeople";
import { marketingReport, M_GROUPS, type MGroup } from "./marketing";

type Json = Record<string, unknown>;
/** Стан CRM одним запитом: нічна копія, розбір переписки, «Сплячі», підказки «та сама людина» */
async function crmStatus(ex: Executor) {
  const [deals] = await ex.execute(sql`select count(*)::int as open_deals, count(*) filter (where d.signals_at is null)::int as not_read_yet, count(*) filter (where d.asked_at is not null)::int as waiting_reply,
      count(*) filter (where d.offered_at is not null)::int as got_price_or_dates,
      count(*) filter (where d.direction_id is not null)::int as with_direction, count(*) filter (where d.departure_id is not null)::int as with_departure, count(*) filter (where d.people_count is not null)::int as with_people_count,
      count(*) filter (where s.code = 'sleeping')::int as sleeping
    from deals d join stages s on s.id = d.stage_id where d.status = 'open' and d.deleted_at is null`) as unknown as object[];
  const twins = await ex.execute(sql`select status, count(*)::int as n from duplicate_suggestions where reason like '%домовились про Telegram%' group by 1`);
  const [quick] = await ex.execute(sql`select count(*)::int as n from quick_replies`) as unknown as { n: number }[];
  return { backup: await backupState(ex), deals, telegram_pairs: twins, quick_replies: quick?.n ?? 0, duplicates: await duplicatesState(ex), namesakes: await namesakesState(ex), webhooks: await webhookState(ex), booking_sheet: await lastSheetImport(ex) };
}

type Tool = { name: string; description: string; inputSchema: Json; run: (ex: Executor, a: Json) => Promise<unknown> };

const PROTOCOL = "2025-06-18";
const s = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const n = (v: unknown, d: number, max: number) => Math.min(Math.max(Number(v) || d, 1), max);
const uuidRe = /^[0-9a-f-]{36}$/i;
const like = (q: string) => `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
const dateArg = (v: unknown, fallback: Date) => { const x = s(v); const d = x ? new Date(x) : fallback; return Number.isNaN(+d) ? fallback : d; };

/** Повідомлення клієнта по всіх каналах (старі → нові) */
async function messagesOf(ex: Executor, clientId: string, limit: number) {
  const rows = await ex.execute(sql`select * from (
      select m.sent_at as at, m.direction, m.sender_type, coalesce(u.full_name, m.sender_name) as sender, a.platform::text as channel, a.name as account,
        m.text, m.meta->>'type' as type, m.meta->>'story' as story, m.meta->>'share' as share, m.meta->>'postText' as post_text,
        (select count(*)::int from attachments at where at.message_id = m.id) as files
      from messages m join conversations c on c.id = m.conversation_id join channel_accounts a on a.id = c.channel_account_id
      left join users u on u.id = m.sender_user_id
      where m.client_id = ${clientId} and m.deleted_at is null and coalesce(m.meta->>'dupOf', '') = '' and m.meta->>'type' is distinct from 'reaction'
      order by m.sent_at desc limit ${limit}) x order by at`);
  return rows;
}

async function findDeals(ex: Executor, a: Json) {
  const q = s(a.query), stage = s(a.stage), pipeline = s(a.pipeline), direction = s(a.direction), status = s(a.status), departure = s(a.departure_id);
  const limit = n(a.limit, 50, 300);
  const silent = Number(a.silent_days) || 0;
  return ex.execute(sql`select d.id, d.title, d.status, p.name as pipeline, st.name as stage, dir.name as direction, dep.title as departure, dep.start_date,
      cl.id as client_id, cl.display_name as client, cl.primary_phone as phone, u.full_name as responsible, d.inquiry_type as source,
      d.amount_eur, d.advance_paid_at, d.created_at, d.last_activity_at, d.lost_reason, d.people_count,
      d.asked_at as waiting_reply_since, d.offered_at as price_or_dates_sent_at,
      (select max(c.last_inbound_at) from conversations c where c.client_id = cl.id) as last_inbound_at,
      (select max(c.last_outbound_at) from conversations c where c.client_id = cl.id) as last_outbound_at,
      (select string_agg(t.name, ', ') from deal_tags dt join tags t on t.id = dt.tag_id where dt.deal_id = d.id) as tags
    from deals d join clients cl on cl.id = d.client_id join pipelines p on p.id = d.pipeline_id join stages st on st.id = d.stage_id
    left join directions dir on dir.id = d.direction_id left join departures dep on dep.id = d.departure_id left join users u on u.id = d.responsible_user_id
    where d.deleted_at is null and cl.excluded_at is null
      ${q ? sql`and (cl.display_name ilike ${like(q)} or d.title ilike ${like(q)} or cl.primary_phone ilike ${like(q)}
        or exists (select 1 from client_contacts cc where cc.client_id = cl.id and cc.value ilike ${like(q)})
        or exists (select 1 from channel_identities ci where ci.client_id = cl.id and ci.username ilike ${like(q.replace(/^@/, ""))}))` : sql``}
      ${stage ? sql`and (st.name ilike ${like(stage)} or st.code = ${stage})` : sql``}
      ${pipeline ? sql`and (p.name ilike ${like(pipeline)} or p.code = ${pipeline})` : sql``}
      ${direction ? sql`and dir.name ilike ${like(direction)}` : sql``}
      ${status ? sql`and d.status::text = ${status}` : sql``}
      ${departure && uuidRe.test(departure) ? sql`and d.departure_id = ${departure}::uuid` : sql``}
      ${silent ? sql`and coalesce((select max(c.last_inbound_at) from conversations c where c.client_id = cl.id), d.created_at) < now() - make_interval(days => ${silent})` : sql``}
    order by d.last_activity_at desc limit ${limit}`);
}

/** Коннектор читає всі дані CRM (рішення власника 19.12) */
const ALL = { id: "00000000-0000-0000-0000-000000000000", permissions: permissionsSchema.parse(DEFAULT_ROLES[0]!.permissions) };

export const TOOLS: Tool[] = [
  {
    name: "search_deals",
    description: "Пошук угод (лідів) CRM 21° WAY: за іменем/телефоном/ніком клієнта, етапом, воронкою, напрямком, статусом (open/won/lost), виїздом або «мовчить N днів». Повертає етап, напрямок, виїзд, відповідального, дату останнього вхідного і вихідного повідомлення.",
    inputSchema: { type: "object", properties: {
      query: { type: "string", description: "Ім'я, телефон, нік Instagram/Telegram або частина назви угоди" },
      stage: { type: "string", description: "Етап, напр. «Кваліфікація», «Переписка / консультація»" },
      pipeline: { type: "string", description: "Воронка: Продажі, Продукт, Повторні продажі" },
      direction: { type: "string", description: "Напрямок туру, напр. «Ісландія»" },
      status: { type: "string", enum: ["open", "won", "lost"] },
      departure_id: { type: "string", description: "ID виїзду (з list_departures)" },
      silent_days: { type: "number", description: "Лише ті, хто не писав нам стільки днів" },
      limit: { type: "number", description: "До 300, за замовчуванням 50" },
    } },
    run: findDeals,
  },
  {
    name: "get_deal",
    description: "Повна картина угоди: клієнт і контакти, етап та історія етапів, виїзд, броні й оплати, нотатки, задачі і вся переписка клієнта по всіх каналах (Instagram, Facebook, WhatsApp, Telegram, коментарі).",
    inputSchema: { type: "object", required: ["deal_id"], properties: { deal_id: { type: "string" }, messages: { type: "number", description: "Скільки останніх повідомлень, до 1000 (за замовчуванням 300)" } } },
    run: async (ex, a) => {
      const id = s(a.deal_id);
      if (!id || !uuidRe.test(id)) throw new Error("deal_id має бути ID угоди");
      const [deal] = await ex.execute(sql`select d.*, p.name as pipeline, st.name as stage, dir.name as direction, dep.title as departure, dep.start_date, u.full_name as responsible
        from deals d join pipelines p on p.id = d.pipeline_id join stages st on st.id = d.stage_id left join directions dir on dir.id = d.direction_id
        left join departures dep on dep.id = d.departure_id left join users u on u.id = d.responsible_user_id where d.id = ${id}::uuid`) as unknown as Json[];
      if (!deal) throw new Error("Угоду не знайдено");
      const clientId = String(deal.client_id);
      const [client, stages, bookings, notes, tasks, messages] = await Promise.all([
        clientInfo(ex, clientId),
        ex.execute(sql`select h.created_at as at, f.name as from_stage, t.name as to_stage, h.reason from deal_stage_history h left join stages f on f.id = h.from_stage_id join stages t on t.id = h.to_stage_id where h.deal_id = ${id}::uuid order by h.created_at`),
        bookingsOf(ex, clientId),
        ex.execute(sql`select n.created_at, u.full_name as author, n.text from notes n left join users u on u.id = n.author_user_id where n.client_id = ${clientId}::uuid and n.deleted_at is null order by n.created_at`),
        ex.execute(sql`select t.title, t.due_at, t.status, u.full_name as assignee from tasks t left join users u on u.id = t.assignee_user_id where t.deal_id = ${id}::uuid order by t.due_at nulls last`),
        messagesOf(ex, clientId, n(a.messages, 300, 1000)),
      ]);
      return { deal, client, stages, bookings, notes, tasks, messages };
    },
  },
  {
    name: "get_client",
    description: "Клієнт за ID або пошуком (ім'я, телефон, нік): контакти, профілі в месенджерах, усі угоди CRM, угоди в інших воронках Kommo, броні й оплати, вся переписка.",
    inputSchema: { type: "object", properties: { client_id: { type: "string" }, query: { type: "string" }, messages: { type: "number" } } },
    run: async (ex, a) => {
      let id = s(a.client_id);
      if (!id && s(a.query)) {
        const q = s(a.query)!;
        const [c] = await ex.execute(sql`select cl.id from clients cl where cl.deleted_at is null and (cl.display_name ilike ${like(q)} or cl.primary_phone ilike ${like(q)}
          or exists (select 1 from client_contacts cc where cc.client_id = cl.id and cc.value ilike ${like(q)})
          or exists (select 1 from channel_identities ci where ci.client_id = cl.id and ci.username ilike ${like(q.replace(/^@/, ""))})) order by cl.last_activity_at desc nulls last limit 1`) as unknown as { id: string }[];
        id = c?.id ?? null;
      }
      if (!id || !uuidRe.test(id)) throw new Error("Клієнта не знайдено");
      const [client, kommo, channels, deals, bookings, messages, merged_cards, hidden_deals] = await Promise.all([
        clientInfo(ex, id),
        kommoLeadsOf(ex, id),
        ex.execute(sql`select a.platform::text as channel, a.name as account, i.username, i.display_name as name, i.external_user_id like 'archive:%' as from_archive, i.external_user_id like 'kommo:%' as from_kommo, i.created_at
          from channel_identities i join channel_accounts a on a.id = i.channel_account_id where i.client_id = ${id}::uuid`),
        ex.execute(sql`select d.id, d.title, d.status, p.name as pipeline, st.name as stage, d.created_at, d.advance_paid_at from deals d join pipelines p on p.id = d.pipeline_id join stages st on st.id = d.stage_id where d.client_id = ${id}::uuid and d.deleted_at is null order by d.created_at`),
        bookingsOf(ex, id),
        messagesOf(ex, id, n(a.messages, 300, 1000)),
        ex.execute(sql`select m.display_name as name, g.reason, coalesce(u.full_name, 'CRM') as by, g.created_at as at, g.undone_at from client_merges g join clients m on m.id = g.merged_client_id left join users u on u.id = g.by_user_id
          where g.primary_client_id = ${id}::uuid order by g.created_at`),
        // Копії й угоди, приховані обʼєднанням: видно, куди поділась угода
        ex.execute(sql`select d.id, d.title, d.status, d.created_at, d.deleted_at, d.delete_reason, d.custom_fields->>'mergedIntoDealId' as merged_into from deals d where d.client_id = ${id}::uuid and d.deleted_at is not null order by d.created_at`),
      ]);
      // Чи вся стара переписка з Kommo вже в CRM - щоб не зробити висновок «раніше не спілкувались» з неповної історії
      const k = kommo.length ? await kommoPeopleStatus(ex) : null;
      const kommo_history = k && { stage: k.stage, read_back_to: k.messages_from, loaded_messages: k.texts_loaded, chats_left: k.talks_left, access_denied: k.historyDenied, error: k.error };
      return { client, channels, deals, hidden_deals, merged_cards, kommo_leads: kommo, kommo_history, bookings, messages };
    },
  },
  {
    name: "search_messages",
    description: "Пошук у переписці всіх каналів за словом або фразою за останні N днів. Повертає повідомлення з клієнтом і відкритою угодою.",
    inputSchema: { type: "object", required: ["query"], properties: { query: { type: "string" }, days: { type: "number", description: "За скільки днів (за замовчуванням 30)" }, direction: { type: "string", enum: ["in", "out"] }, limit: { type: "number" } } },
    run: (ex, a) => {
      const q = s(a.query);
      if (!q) throw new Error("Вкажіть query");
      const dir = s(a.direction);
      return ex.execute(sql`select m.sent_at, m.direction, ch.platform::text as channel, cl.id as client_id, cl.display_name as client, m.text,
          (select d.id from deals d where d.client_id = cl.id and d.status = 'open' and d.deleted_at is null order by d.created_at desc limit 1) as open_deal_id
        from messages m join conversations c on c.id = m.conversation_id join channel_accounts ch on ch.id = c.channel_account_id left join clients cl on cl.id = m.client_id
        where m.text ilike ${like(q)} and m.sent_at > now() - make_interval(days => ${n(a.days, 30, 3650)}) and m.deleted_at is null and (m.meta->>'dupOf') is null
          ${dir === "in" || dir === "out" ? sql`and m.direction = ${dir}` : sql``}
        order by m.sent_at desc limit ${n(a.limit, 50, 300)}`);
    },
  },
  {
    name: "recent_conversations",
    description: "Відкриті угоди з останніми повідомленнями - для оцінки, хто активний, хто думає, хто ігнорує. Фільтр за напрямком, виїздом і етапом.",
    inputSchema: { type: "object", properties: { direction: { type: "string" }, departure_id: { type: "string" }, stage: { type: "string" }, per_deal: { type: "number", description: "Повідомлень на угоду (за замовчуванням 8)" }, limit: { type: "number", description: "Угод, до 100 (за замовчуванням 40)" } } },
    run: async (ex, a) => {
      const deals = await findDeals(ex, { ...a, status: "open", limit: n(a.limit, 40, 100) }) as unknown as Json[];
      const per = n(a.per_deal, 8, 30);
      return Promise.all(deals.map(async (d) => ({ ...d, messages: await messagesOf(ex, String(d.client_id), per) })));
    },
  },
  {
    name: "kommo_sync_status",
    description: "Стан звʼязку з Kommo: скільки людей і чатів знайдено, звʼязано, догружено повідомлень; чи є доступ до історії чатів і помилки. Поле crm - те саме, що crm_status.",
    inputSchema: { type: "object", properties: {} },
    run: async (ex) => ({ ...(await kommoPeopleStatus(ex)), crm: await crmStatus(ex) }),
  },
  {
    name: "today",
    description: "Екран «Сьогодні»: хто чекає відповіді, хто отримав ціну або дати й замовк, задачі на сьогодні.",
    inputSchema: { type: "object", properties: { limit: { type: "number", description: "Скільки рядків у кожному списку (типово 50)" } } },
    run: (ex, a) => { const l = n(a.limit, 50, 300); return todayData(ex, ALL, { mine: false, tasks: true, limits: { asked: l, offered: l, tasks: l } }); },
  },
  {
    name: "who_to_invite",
    description: "Кого запросити у виїзд: люди, які питали про цей напрямок і не купили (угоди, реклама, турові воронки Kommo), з останнім повідомленням.",
    inputSchema: { type: "object", properties: { departure_id: { type: "string", description: "ID виїзду з list_departures" }, limit: { type: "number" } }, required: ["departure_id"] },
    run: async (ex, a) => { const r = await inviteList(ex, ALL, String(a.departure_id)); return { ...r, rows: r.rows.slice(0, n(a.limit, 100, 1500)) }; },
  },
  {
    name: "crm_status",
    description: "Стан CRM: нічна копія бази, скільки угод уже розібрано за перепискою, скільки чекають відповіді і «Сплячих», підказки «та сама людина».",
    inputSchema: { type: "object", properties: {} },
    run: (ex) => crmStatus(ex),
  },
  {
    name: "pipeline_summary",
    description: "Скільки угод зараз на кожному етапі кожної воронки (або однієї).",
    inputSchema: { type: "object", properties: { pipeline: { type: "string" }, direction: { type: "string" } } },
    run: (ex, a) => {
      const p = s(a.pipeline), dir = s(a.direction);
      return ex.execute(sql`select p.name as pipeline, st.name as stage, st.sort, count(d.id)::int as deals
        from stages st join pipelines p on p.id = st.pipeline_id
        left join deals d on d.stage_id = st.id and d.deleted_at is null and (d.status = 'open' or st.kind <> 'open')
          ${dir ? sql`and exists (select 1 from directions x where x.id = d.direction_id and x.name ilike ${like(dir)})` : sql``}
        where st.is_active and p.is_active ${p ? sql`and (p.name ilike ${like(p)} or p.code = ${p})` : sql``}
        group by p.name, p.sort, st.name, st.sort order by p.sort, st.sort`);
    },
  },
  {
    name: "client_path",
    description: "Воронка «шлях клієнта» за період: скільки угод дійшло до кожного кроку (звернення → в роботі → кваліфікація → консультація → аванс → в турі → відгук) і конверсія між кроками.",
    inputSchema: { type: "object", properties: { from: { type: "string", description: "Дата початку YYYY-MM-DD" }, to: { type: "string" }, source: { type: "string", enum: ["ads", "organic"] } } },
    run: (ex, a) => {
      const to = dateArg(a.to, new Date());
      return clientPath(ex, { from: dateArg(a.from, new Date(+to - 30 * 86400_000)), to, source: a.source === "ads" || a.source === "organic" ? a.source : null });
    },
  },
  {
    name: "list_departures",
    description: "Виїзди (заїзди): дати, ліміт місць, заброньовано, скільки людей цікавиться датою, оплачено і очікується. З напрямком - ще й to_invite: скільки людей питали про нього й не купили (список - who_to_invite).",
    inputSchema: { type: "object", properties: { direction: { type: "string" }, upcoming_only: { type: "boolean" } } },
    run: async (ex, a) => {
      const dir = s(a.direction);
      const rows = await ex.execute(sql`select dep.id, dep.title, dir.name as direction, dep.start_date::text as start_date, dep.end_date, dep.seat_limit, dep.price_eur, dep.status,
          (select coalesce(sum(b.seats), 0)::int from bookings b where b.departure_id = dep.id and b.status <> 'Відміна' and b.cancelled_at is null) as booked,
          (select count(*)::int from deals d join pipelines p on p.id = d.pipeline_id where d.departure_id = dep.id and d.status = 'open' and d.deleted_at is null and p.code <> 'product') as interested
        from departures dep left join directions dir on dir.id = dep.direction_id
        where true ${dir ? sql`and dir.name ilike ${like(dir)}` : sql``} ${a.upcoming_only !== false ? sql`and (dep.start_date is null or dep.start_date >= current_date)` : sql``}
        order by dep.start_date nulls last limit 300`) as unknown as { id: string; start_date: string | null; seat_limit: number | null; status: string | null; booked: number }[];
      // Гроші й статус - ті самі, що на екрані «Виїзди»: повернення віднімаються, відмінені броні не рахуються
      const money = new Map((await departureMoney(ex)).map((m) => [m.id, m]));
      const today = kyivDay(new Date());
      const list = rows.map((r) => ({ ...r, status: departureStatus({ startDate: r.start_date, seatLimit: r.seat_limit, status: r.status }, r.booked, today),
        paid_eur: Number(money.get(r.id)?.paid ?? 0), expected_eur: Number(money.get(r.id)?.expected ?? 0) }));
      if (!dir || a.upcoming_only === false) return list;
      const out = [];
      for (const [i, x] of list.entries()) out.push(i < 5 ? { ...x, to_invite: (await inviteList(ex, ALL, String(x.id))).total } : x);
      return out;
    },
  },
  {
    name: "marketing_report",
    description: "Маркетинг за період: витрати реклами ($ як у кабінеті), покази, охоплення, кліки, переписки, ціна переписки, заявки, кваліфіковані, броні, ціна клієнта, виручка (EUR), ROAS, органіка. Групування: direction, audience, campaign, adset, ad, source.",
    inputSchema: { type: "object", properties: { from: { type: "string" }, to: { type: "string" }, group: { type: "string", enum: M_GROUPS } } },
    run: (ex, a) => {
      const to = dateArg(a.to, new Date());
      const g = (M_GROUPS as string[]).includes(String(a.group)) ? (a.group as MGroup) : "direction";
      return marketingReport(ex, dateArg(a.from, new Date(+to - 30 * 86400_000)), to, g);
    },
  },
  {
    name: "guide_stats",
    description: "Гайди за період: по кожному гайду - кодові слова, скільки людей запросили (написали кодове слово), кому надіслано посилання, скільки разів відкрили, угоди й броні після гайду, сума броней (EUR).",
    inputSchema: { type: "object", properties: { from: { type: "string" }, to: { type: "string" } } },
    run: (ex, a) => {
      const to = dateArg(a.to, new Date());
      return guideStats(ex, { from: dateArg(a.from, new Date(+to - 30 * 86400_000)), to });
    },
  },
];

async function clientInfo(ex: Executor, id: string) {
  const [c] = await ex.execute(sql`select cl.id, cl.display_name, cl.first_name, cl.last_name, cl.birth_date, cl.primary_phone, cl.primary_email, cl.country,
      cl.customer_since, cl.first_touch_at, cl.notes, u.full_name as responsible,
      (select json_agg(json_build_object('kind', cc.kind, 'value', cc.value)) from client_contacts cc where cc.client_id = cl.id) as contacts,
      (select string_agg(t.name, ', ') from client_tags ct join tags t on t.id = ct.tag_id where ct.client_id = cl.id) as tags
    from clients cl left join users u on u.id = cl.responsible_user_id where cl.id = ${id}::uuid`) as unknown as Json[];
  return c ?? null;
}

function bookingsOf(ex: Executor, clientId: string) {
  return ex.execute(sql`select b.contract_no, dep.title as departure, dep.start_date, b.status, b.seats, b.price_eur, b.role, b.fly_from, b.route, b.mismatch,
      (select json_agg(json_build_object('date', p.paid_at, 'type', p.type, 'eur', p.amount_eur) order by p.paid_at) from payments p where p.booking_id = b.id) as payments
    from bookings b left join departures dep on dep.id = b.departure_id where b.client_id = ${clientId}::uuid order by dep.start_date`);
}

/** Обробка одного запиту JSON-RPC; null - відповідь не потрібна (сповіщення) */
export async function mcpHandle(ex: Executor, msg: Json): Promise<Json | null> {
  const id = msg.id ?? null;
  const method = String(msg.method ?? "");
  const ok = (result: unknown) => ({ jsonrpc: "2.0", id, result });
  const err = (code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });
  if (id === null && method.startsWith("notifications/")) return null;
  switch (method) {
    case "initialize": {
      const asked = String((msg.params as Json | undefined)?.protocolVersion ?? PROTOCOL);
      return ok({
        protocolVersion: /^\d{4}-\d{2}-\d{2}$/.test(asked) ? asked : PROTOCOL,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "crm-21way", title: "CRM 21° WAY", version: "1.0.0" },
        instructions: "CRM туристичної компанії 21° WAY (авторські тури). Угода = лід. Воронки: Продажі → Продукт (після авансу) → Повторні продажі. Гроші броней і оплат - EUR, реклама - $ як у кабінеті. Лише читання.",
      });
    }
    case "ping": return ok({});
    case "tools/list": return ok({ tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema, annotations: { readOnlyHint: true } })) });
    case "tools/call": {
      const p = (msg.params ?? {}) as Json;
      const tool = TOOLS.find((t) => t.name === p.name);
      if (!tool) return err(-32602, `Невідомий інструмент ${String(p.name)}`);
      try {
        const data = await tool.run(ex, (p.arguments ?? {}) as Json);
        const text = JSON.stringify(data, (_k, v) => (typeof v === "bigint" ? Number(v) : v));
        return ok({ content: [{ type: "text", text: text.length > 400_000 ? `${text.slice(0, 400_000)}…(обрізано, звузьте запит)` : text }], isError: false });
      } catch (e) {
        return ok({ content: [{ type: "text", text: `Помилка: ${(e as Error).message}` }], isError: true });
      }
    }
    default: return id === null ? null : err(-32601, `Метод ${method} не підтримується`);
  }
}
