/**
 * Угоди: створення, рух по етапах, автоматичні правила.
 * - Нове звернення без відкритої угоди → угода «Нове звернення».
 * - Повідомлення клієнта по відкритій угоді → угода піднімається (останнє повідомлення, лічильник непрочитаних),
 *   «Не відповідає»/«Фоллоуап» → «В роботі», «Підписався» → «Нове звернення».
 * - Перша відповідь менеджера на «Новому зверненні» → «В роботі» автоматично.
 * Сімʼя = 1 угода, кілька броней (брони - етап ERP).
 */
import { and, asc, desc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { schema, type Executor } from "../db/client";
import { AppError, ConflictError, notFound } from "../lib/errors";
import { audit, recordFieldChanges, SYSTEM, type Actor } from "./audit";
import { PIPELINES, PRODUCT_STAGE, REVIVE_STAGES, STAGE, pipelineId, stageId, tagId } from "./refs";
import { tagForInquiry, type InquiryType } from "./touchpoints";
import { canSee, type Permissions } from "../lib/permissions";
import { dealFilterConds, type Filter } from "./filters";

/**
 * Відкрита угода клієнта. Без коду воронки - у будь-якій воронці (продаж, продукт, повторні):
 * людина, що вже в продуктовій воронці, пише - піднімається та сама угода, нова в «Продажах» не створюється.
 */
export async function findOpenDeal(ex: Executor, clientId: string, pipelineCode?: string) {
  const conds = [eq(schema.deals.clientId, clientId), eq(schema.deals.status, "open"), isNull(schema.deals.deletedAt)];
  if (pipelineCode) conds.push(eq(schema.deals.pipelineId, await pipelineId(ex, pipelineCode)));
  return ex.query.deals.findFirst({ where: and(...conds), orderBy: desc(schema.deals.lastActivityAt) });
}

export async function hasEarlierDeals(ex: Executor, clientId: string, exceptDealId?: string) {
  const r = await ex.select({ n: sql<number>`count(*)::int` }).from(schema.deals)
    .where(and(eq(schema.deals.clientId, clientId), isNull(schema.deals.deletedAt), exceptDealId ? sql`${schema.deals.id} <> ${exceptDealId}` : sql`true`));
  return (r[0]?.n ?? 0) > 0;
}

export async function createDeal(ex: Executor, actor: Actor, input: {
  clientId: string; pipelineCode?: string; stageCode?: string; title?: string; responsibleUserId?: string | null;
  inquiryType?: InquiryType | null; isRepeat?: boolean; directionId?: string | null; departureId?: string | null;
  amountEur?: string | null; at?: Date; touchpointId?: string | null;
}) {
  const pipelineCode = input.pipelineCode ?? PIPELINES.main;
  const pid = await pipelineId(ex, pipelineCode);
  const sid = await stageId(ex, pipelineCode, input.stageCode ?? STAGE.newInquiry);
  const client = await ex.query.clients.findFirst({ where: eq(schema.clients.id, input.clientId) });
  if (!client) throw notFound("Клієнта");
  let title = input.title;
  if (!title) {
    const dir = input.directionId ? await ex.query.directions.findFirst({ where: eq(schema.directions.id, input.directionId) }) : null;
    title = `${client.displayName} · ${dir?.name ?? "Звернення"}`;
  }
  const at = input.at ?? new Date();
  const inserted = await ex.insert(schema.deals).values({
    clientId: input.clientId, pipelineId: pid, stageId: sid, title,
    responsibleUserId: input.responsibleUserId ?? client.responsibleUserId ?? null,
    inquiryType: input.inquiryType ?? null, isRepeat: input.isRepeat ?? false,
    directionId: input.directionId ?? null, departureId: input.departureId ?? null, amountEur: input.amountEur ?? null,
    firstTouchpointId: input.touchpointId ?? null, lastTouchpointId: input.touchpointId ?? null,
    lastActivityAt: at, stageChangedAt: at, createdAt: at,
  }).onConflictDoNothing().returning();
  const d = inserted[0];
  if (!d) {
    // Паралельно вже створили відкриту угоду - повертаємо її
    const existing = await findOpenDeal(ex, input.clientId, pipelineCode);
    if (existing) return { deal: existing, created: false };
    throw new AppError("deal_create_failed", "Не вдалося створити угоду");
  }
  await ex.insert(schema.dealStageHistory).values({ dealId: d.id, fromStageId: null, toStageId: sid, byUserId: actor.userId, reason: "created", at });
  if (input.inquiryType) await tagDeal(ex, d.id, tagForInquiry(input.inquiryType));
  if (input.isRepeat) await tagDeal(ex, d.id, "repeat");
  await audit(ex, actor, "deal.create", "deal", d.id, { pipeline: pipelineCode, inquiryType: input.inquiryType });
  return { deal: d, created: true };
}

export async function tagDeal(ex: Executor, dealId: string, code: string | null, userId: string | null = null) {
  if (!code) return;
  const tid = await tagId(ex, code);
  if (tid) await ex.insert(schema.dealTags).values({ dealId, tagId: tid, addedByUserId: userId }).onConflictDoNothing();
}

async function stageById(ex: Executor, id: string) {
  const s = await ex.query.stages.findFirst({ where: eq(schema.stages.id, id) });
  if (!s) throw notFound("Етап");
  return s;
}

/** Переміщення угоди на етап. expectedStageId - захист від одночасного переміщення двома людьми. */
export async function moveDeal(ex: Executor, actor: Actor, dealId: string, toStageId: string, opts: {
  reason?: string; expectedStageId?: string; lostReason?: string | null; at?: Date;
} = {}) {
  const d = await ex.query.deals.findFirst({ where: eq(schema.deals.id, dealId) });
  if (!d || d.deletedAt) throw notFound("Угоду");
  if (opts.expectedStageId && opts.expectedStageId !== d.stageId) {
    throw new ConflictError("Угоду вже перемістив інший користувач", { currentStageId: d.stageId });
  }
  if (d.stageId === toStageId) return d;
  const to = await stageById(ex, toStageId);
  if (to.pipelineId !== d.pipelineId) throw new AppError("wrong_pipeline", "Етап належить іншій воронці");
  if (to.kind === "lost" && !opts.lostReason && actor.userId) throw new AppError("lost_reason_required", "Вкажіть причину відмови");
  const at = opts.at ?? new Date();
  const status = to.kind === "won" ? "won" : to.kind === "lost" ? "lost" : "open";
  if (status === "open" && d.status !== "open") {
    const other = await findOpenDealById(ex, d.clientId, d.pipelineId);
    if (other && other.id !== d.id) throw new AppError("open_deal_exists", "У клієнта вже є відкрита угода в цій воронці");
  }
  const [u] = await ex.update(schema.deals).set({
    stageId: toStageId, status, stageChangedAt: at, updatedAt: at, boardPosition: null,
    closedAt: status === "open" ? null : at, lostReason: status === "lost" ? opts.lostReason ?? null : null,
  }).where(eq(schema.deals.id, dealId)).returning();
  await ex.insert(schema.dealStageHistory).values({ dealId, fromStageId: d.stageId, toStageId, byUserId: actor.userId, reason: opts.reason ?? "manual", at });
  await audit(ex, actor, "deal.stage", "deal", dealId, { from: d.stageId, to: toStageId, reason: opts.reason ?? "manual" });
  return u!;
}

async function findOpenDealById(ex: Executor, clientId: string, pid: string) {
  return ex.query.deals.findFirst({
    where: and(eq(schema.deals.clientId, clientId), eq(schema.deals.pipelineId, pid), eq(schema.deals.status, "open"), isNull(schema.deals.deletedAt)),
  });
}

/** Нове повідомлення клієнта по відкритій угоді */
export async function bumpDealOnInbound(ex: Executor, dealId: string, at: Date) {
  const d = await ex.query.deals.findFirst({ where: eq(schema.deals.id, dealId) });
  if (!d) return null;
  await ex.update(schema.deals).set({
    lastActivityAt: sql`greatest(${schema.deals.lastActivityAt}, ${at.toISOString()}::timestamptz)`,
    unreadCount: sql`${schema.deals.unreadCount} + 1`, updatedAt: new Date(),
  }).where(eq(schema.deals.id, dealId));
  const st = await stageById(ex, d.stageId);
  const pipe = await ex.query.pipelines.findFirst({ where: eq(schema.pipelines.id, d.pipelineId) });
  if (pipe?.code !== PIPELINES.main) return d;
  if (REVIVE_STAGES.includes(st.code)) {
    // Людина з «Бази клієнтів» написала знову - проходить воронку заново (запис 100)
    return moveDeal(ex, SYSTEM, dealId, await stageId(ex, PIPELINES.main, STAGE.newInquiry), { reason: "client_replied", at });
  }
  if (st.code === STAGE.subscribed) {
    return moveDeal(ex, SYSTEM, dealId, await stageId(ex, PIPELINES.main, STAGE.newInquiry), { reason: "client_wrote_after_subscription", at });
  }
  if (st.code === STAGE.sleeping) return moveDeal(ex, SYSTEM, dealId, await stageBeforeSleep(ex, dealId, d.stageId), { reason: "woke_client", at });
  return d;
}

/** Етап, з якого угода пішла у «Сплячі» (запис 133): туди вона й повертається, коли людина написала. Невідомо - «В роботі» */
export async function stageBeforeSleep(ex: Executor, dealId: string, sleepingId: string): Promise<string> {
  const [h] = await ex.select({ from: schema.dealStageHistory.fromStageId }).from(schema.dealStageHistory)
    .innerJoin(schema.stages, eq(schema.stages.id, schema.dealStageHistory.fromStageId))
    .where(and(eq(schema.dealStageHistory.dealId, dealId), eq(schema.dealStageHistory.toStageId, sleepingId), eq(schema.stages.isActive, true)))
    .orderBy(desc(schema.dealStageHistory.at)).limit(1);
  return h?.from ?? stageId(ex, PIPELINES.main, STAGE.inWork);
}

/** Відповідь менеджера (з CRM або з телефону) */
export async function onManagerReply(ex: Executor, dealId: string, at: Date, userId: string | null) {
  const d = await ex.query.deals.findFirst({ where: eq(schema.deals.id, dealId) });
  if (!d || d.status !== "open") return d ?? null;
  await ex.update(schema.deals).set({
    unreadCount: 0, firstResponseAt: d.firstResponseAt ?? at,
    lastActivityAt: sql`greatest(${schema.deals.lastActivityAt}, ${at.toISOString()}::timestamptz)`,
    responsibleUserId: d.responsibleUserId ?? userId, updatedAt: new Date(),
  }).where(eq(schema.deals.id, dealId));
  const st = await stageById(ex, d.stageId);
  if (st.code === STAGE.newInquiry || st.code === STAGE.subscribed || st.code === STAGE.sleeping) {
    const pipe = await ex.query.pipelines.findFirst({ where: eq(schema.pipelines.id, d.pipelineId) });
    if (pipe?.code === PIPELINES.main) {
      return moveDeal(ex, { userId }, dealId, await stageId(ex, PIPELINES.main, STAGE.inWork), { reason: st.code === STAGE.sleeping ? "woke_us" : "manager_replied", at });
    }
  }
  return d;
}

const DEAL_EDITABLE = ["title", "responsibleUserId", "amountEur", "directionId", "departureId", "inquiryType", "customFields", "lostReason", "peopleCount"] as const;
type DealPatch = Partial<Record<(typeof DEAL_EDITABLE)[number], unknown>>;

export async function updateDeal(ex: Executor, actor: Actor, dealId: string, patch: DealPatch, expected?: DealPatch) {
  const d = await ex.query.deals.findFirst({ where: eq(schema.deals.id, dealId) });
  if (!d || d.deletedAt) throw notFound("Угоду");
  const keys = Object.keys(patch).filter((k): k is (typeof DEAL_EDITABLE)[number] => (DEAL_EDITABLE as readonly string[]).includes(k));
  if (expected) {
    const conflicts = keys.filter((k) => k in expected && JSON.stringify(d[k] ?? null) !== JSON.stringify(expected[k] ?? null))
      .map((k) => ({ field: k, current: d[k] ?? null, yours: patch[k] }));
    if (conflicts.length) throw new ConflictError("Поки ви редагували, ці поля змінив інший користувач", { conflicts });
  }
  const set: Record<string, unknown> = {};
  for (const k of keys) set[k] = patch[k];
  if (!keys.length) return d;
  const [u] = await ex.update(schema.deals).set({ ...set, updatedAt: new Date() }).where(eq(schema.deals.id, dealId)).returning();
  await recordFieldChanges(ex, actor, "deal", dealId, d as Record<string, unknown>, set);
  return u!;
}

/**
 * «Прийшов з Threads» (запис 138): Threads веде людей у Telegram, і звідки вона, знає лише менеджер. Джерело ставиться вручну
 * й автоматикою не змінюється; повторне натискання повертає джерело, яке було.
 */
export async function setFromThreads(ex: Executor, actor: Actor, dealId: string, on: boolean) {
  const d = await ex.query.deals.findFirst({ where: eq(schema.deals.id, dealId) });
  if (!d || d.deletedAt) throw notFound("Угоду");
  if ((d.inquiryType === "threads") === on) return d;
  const { sourceBeforeThreads, ...rest } = (d.customFields ?? {}) as Record<string, unknown> & { sourceBeforeThreads?: InquiryType | null };
  const next: InquiryType | null = on ? "threads" : sourceBeforeThreads ?? null;
  // «Повторне звернення» - мітка клієнта, а не джерела: вона лишається
  const old = d.inquiryType && d.inquiryType !== "repeat" ? tagForInquiry(d.inquiryType) : null;
  const oldTag = old ? await tagId(ex, old) : null;
  if (oldTag) await ex.delete(schema.dealTags).where(and(eq(schema.dealTags.dealId, dealId), eq(schema.dealTags.tagId, oldTag)));
  if (next) await tagDeal(ex, dealId, tagForInquiry(next), actor.userId);
  const u = await updateDeal(ex, actor, dealId, { inquiryType: next });
  await ex.update(schema.deals).set({ customFields: on ? { ...rest, sourceBeforeThreads: d.inquiryType } : rest }).where(eq(schema.deals.id, dealId));
  return u;
}

/** Порядок карток у колонці: спершу нові та без місця (за активністю), далі - як розставив менеджер (запис 85) */
const BOARD_ORDER = sql`(${schema.deals.boardPosition} is not null), ${schema.deals.boardPosition}, ${schema.deals.lastActivityAt} desc, ${schema.deals.id}`;

/**
 * Картку кинули в колонку: стає одразу після картки afterId (null - на початок). Дошка завантажена частинами (запис 128), тому
 * порядок рахує сервер: місце між сусідами - дробове, решта карток не змінюється; картки без місця, що опинилися нижче, отримують його.
 */
export async function placeOnBoard(ex: Executor, actor: Actor, dealId: string, stageId: string, afterId: string | null) {
  const list = await ex.select({ id: schema.deals.id, pos: schema.deals.boardPosition }).from(schema.deals)
    .where(and(eq(schema.deals.stageId, stageId), isNull(schema.deals.deletedAt), sql`${schema.deals.id} <> ${dealId}`)).orderBy(BOARD_ORDER);
  const at = afterId ? list.findIndex((d) => d.id === afterId) + 1 : 0;
  const below = list.slice(at);
  const unplaced = below.filter((d) => d.pos == null);
  const next = below.find((d) => d.pos != null)?.pos ?? null;
  const prev = list[at - 1]?.pos ?? null;
  let places: { id: string; pos: number }[];
  if (unplaced.length) {
    const start = (next ?? 0) - unplaced.length - 1;
    places = [dealId, ...unplaced.map((d) => d.id)].map((id, i) => ({ id, pos: start + i }));
  } else {
    const pos = next == null ? (prev ?? 0) + 1 : prev == null ? next - 1 : (prev + next) / 2;
    // Місця між сусідами вже немає (десятки перетягувань в одну точку) - нумеруємо розставлені картки заново
    places = pos === prev || pos === next
      ? [...list.slice(0, at).filter((d) => d.pos != null).map((d) => d.id), dealId, ...below.map((d) => d.id)].map((id, i) => ({ id, pos: i + 1 }))
      : [{ id: dealId, pos }];
  }
  await ex.execute(sql`update deals d set board_position = x.pos from jsonb_to_recordset(${JSON.stringify(places)}::jsonb) as x(id uuid, pos double precision)
    where d.id = x.id and d.stage_id = ${stageId} and d.deleted_at is null`);
  await audit(ex, actor, "deal.order", "deal", dealId, { stageId });
  return { ok: true };
}

/** На клієнті угоди стоїть зірочка цього користувача */
const starredBy = (userId: string) => sql`exists (select 1 from client_stars cs where cs.client_id = ${schema.deals.clientId} and cs.user_id = ${userId})`;

type BoardFilter = { pipelineCode?: string; filter?: Filter };

/** Умови дошки: відкриті угоди + закриті за останні 30 днів (якщо фільтр не задає статус чи дату), у межах прав користувача */
async function boardConds(ex: Executor, user: { id: string; permissions: Permissions }, f: BoardFilter) {
  const conds: (SQL | undefined)[] = [isNull(schema.deals.deletedAt), ...dealFilterConds(f.filter ?? {})];
  if (f.pipelineCode) conds.push(eq(schema.deals.pipelineId, await pipelineId(ex, f.pipelineCode)));
  if (f.filter?.starred) conds.push(starredBy(user.id));
  // Обраних видно й тоді, коли угоду закрили давно
  if (!f.filter?.status?.length && !f.filter?.createdFrom && !f.filter?.starred) {
    conds.push(sql`(${schema.deals.status} = 'open' or coalesce(${schema.deals.closedAt}, ${schema.deals.lastActivityAt}) > now() - interval '30 days')`);
  }
  conds.push(...(await scopeConds(ex, user)));
  return conds;
}

export const BOARD_PAGE = 50;
export type BoardCard = {
  id: string; stageId: string; clientId: string; clientName: string; clientAvatar: string | null; direction: string | null; title: string;
  inquiryType: InquiryType | null; amountEur: string | null; advancePaidAt: string | null; lastActivityAt: string; unreadCount: number;
  responsibleUserId: string | null; lastText: string | null; lastDir: "in" | "out" | null;
  askedAt: string | null; starred: boolean;
  /** Лише у воронці «Продукт» (запис 151): дати туру і гроші всіх броней угоди. due - найближчий термін доплати */
  start: string | null; end: string | null; price: number | null; paid: number | null; due: string | null;
};
export type BoardColumn = { stageId: string; total: number; sum: number; cards: BoardCard[] };

/**
 * Дошка (запис 128): у кожній колонці - перші картки (limits: скільки вже догорнуто), а кількість і сума - по всіх угодах етапу.
 * Сума - лише угоди з авансом (запис 82). Останнє повідомлення - лише з каналів, доступних користувачу.
 */
export async function boardDeals(ex: Executor, user: { id: string; permissions: Permissions }, f: BoardFilter = {}, limits: Record<string, number> = {}): Promise<BoardColumn[]> {
  const conds = await boardConds(ex, user, f);
  const wanted = Object.entries(limits).filter(([id, n]) => /^[0-9a-f-]{36}$/i.test(id) && n > 0);
  const limit = wanted.length
    ? sql`case x.stage_id ${sql.join(wanted.map(([id, n]) => sql`when ${id}::uuid then ${Math.min(Math.round(n), 5000)}::int`), sql` `)} else ${BOARD_PAGE}::int end` : sql`${BOARD_PAGE}::int`;
  // «Продукт»: найближчий виліт зверху; у межах одного виїзду - порядок, який розставив менеджер
  const product = f.pipelineCode === PIPELINES.product, money = product && canSee(user.permissions, "payments");
  const order = product ? sql`(select dp.start_date from departures dp where dp.id = ${schema.deals.departureId}) nulls last, ${BOARD_ORDER}` : BOARD_ORDER;
  const channels = user.permissions.channels;
  const channelCond = channels === "*" ? sql`` : channels.length
    ? sql`and exists (select 1 from conversations cv where cv.id = m.conversation_id and cv.channel_account_id in (${sql.join(channels.map((c) => sql`${c}::uuid`), sql`, `)}))` : sql`and false`;
  const rows = await ex.execute(sql`
    with x as (
      select ${schema.deals.id} as id, ${schema.deals.stageId} as stage_id, ${schema.deals.clientId} as client_id, ${schema.clients.displayName} as client_name,
        ${schema.clients.avatarUrl} as client_avatar, ${schema.deals.directionId} as direction_id, ${schema.deals.title} as title, ${schema.deals.inquiryType}::text as inquiry_type,
        ${schema.deals.amountEur} as amount_eur, ${schema.deals.advancePaidAt} as advance_paid_at, ${schema.deals.lastActivityAt} as last_activity_at,
        ${schema.deals.unreadCount} as unread_count, ${schema.deals.responsibleUserId} as responsible_user_id,
        ${schema.deals.askedAt} as asked_at, ${starredBy(user.id)} as starred, ${schema.deals.departureId} as departure_id,
        row_number() over (partition by ${schema.deals.stageId} order by ${order}) as rn,
        count(*) over (partition by ${schema.deals.stageId}) as total,
        coalesce(sum(${schema.deals.amountEur}) filter (where ${schema.deals.advancePaidAt} is not null) over (partition by ${schema.deals.stageId}), 0) as sum
      from ${schema.deals} inner join ${schema.clients} on ${schema.clients.id} = ${schema.deals.clientId} where ${and(...conds)}
    )
    select x.id, x.stage_id as "stageId", x.client_id as "clientId", x.client_name as "clientName", x.client_avatar as "clientAvatar", dir.name as direction, x.title,
      x.inquiry_type as "inquiryType", x.amount_eur as "amountEur", x.advance_paid_at as "advancePaidAt", x.last_activity_at as "lastActivityAt",
      x.unread_count as "unreadCount", x.responsible_user_id as "responsibleUserId", lm.text as "lastText", lm.direction as "lastDir",
      x.asked_at as "askedAt", x.starred, ${product ? sql`dp.start_date::text` : sql`null::text`} as start, ${product ? sql`dp.end_date::text` : sql`null::text`} as "end",
      ${money ? sql`bk.price` : sql`null::float`} as price, ${money ? sql`bk.paid` : sql`null::float`} as paid, ${money ? sql`bk.due` : sql`null::text`} as due,
      x.total::int as total, x.sum::float as sum
    from x left join directions dir on dir.id = x.direction_id
    ${product ? sql`left join departures dp on dp.id = x.departure_id
    left join lateral (
      select sum(b.price_eur)::float as price, sum(pp.paid)::float as paid, (min(b.due_date) filter (where b.price_eur - pp.paid > 0.005))::text as due
      from bookings b left join lateral (select coalesce(sum(case when p.type = 'Повернення' then -p.amount_eur else p.amount_eur end), 0) as paid from payments p where p.booking_id = b.id) pp on true
      where b.deal_id = x.id and b.status <> 'Відміна'
    ) bk on true` : sql``}
    left join lateral (
      select m.direction::text as direction, coalesce(nullif(left(m.text, 160), ''), case when m.meta->>'type' = 'reaction' then 'Реакція ' || coalesce(m.meta->>'emoji', '') else 'Вкладення' end) as text
      from messages m where m.client_id = x.client_id and (m.meta->>'dupOf') is null and m.deleted_at is null ${channelCond}
      order by m.sent_at desc limit 1
    ) lm on true
    where x.rn <= ${limit} order by x.stage_id, x.rn`) as unknown as (BoardCard & { total: number; sum: number })[];
  const cols = new Map<string, BoardColumn>();
  for (const { total, sum, ...card } of rows) {
    let c = cols.get(card.stageId);
    if (!c) cols.set(card.stageId, c = { stageId: card.stageId, total, sum, cards: [] });
    c.cards.push(card);
  }
  return [...cols.values()];
}

/** Відбиток дошки: вона опитує його кожні 5 с і тягне картки лише коли щось змінилось */
export async function dealsStamp(ex: Executor, user: { id: string; permissions: Permissions }, f: BoardFilter = {}) {
  const conds = await boardConds(ex, user, f);
  const [r] = await ex.select({
    s: sql<string>`count(*) || ':' || coalesce(max(${schema.deals.updatedAt})::text, '') || ':' || coalesce(max(${schema.clients.updatedAt})::text, '') || ':' || coalesce(sum(${schema.deals.unreadCount}), 0)
      || ':' || (select count(*) || '.' || coalesce(max(cs.created_at)::text, '') from client_stars cs where cs.user_id = ${user.id})
      ${f.pipelineCode === PIPELINES.product ? sql`|| ':' || (select count(*) || '.' || coalesce(sum(amount_eur), 0) from payments) || ':' || (select coalesce(sum(price_eur), 0) || '.' || coalesce(max(updated_at)::text, '') from bookings)
        || ':' || (select coalesce(sum(start_date - date '2020-01-01'), 0) from departures)` : sql``}`,
  }).from(schema.deals).innerJoin(schema.clients, eq(schema.clients.id, schema.deals.clientId)).where(and(...conds));
  return r?.s ?? "";
}

export async function scopeConds(ex: Executor, user: { id: string; permissions: Permissions }): Promise<SQL[]> {
  const p = user.permissions;
  const out: SQL[] = [];
  if (p.scope === "own") out.push(eq(schema.deals.responsibleUserId, user.id));
  if (p.pipelines !== "*") {
    const ids = (await ex.select({ id: schema.pipelines.id }).from(schema.pipelines).where(inArray(schema.pipelines.code, p.pipelines.length ? p.pipelines : ["__none__"]))).map((r) => r.id);
    out.push(inArray(schema.deals.pipelineId, ids.length ? ids : ["00000000-0000-0000-0000-000000000000"]));
  }
  return out;
}

export async function getPipelinesWithStages(ex: Executor, opts: { includeArchived?: boolean } = {}) {
  const ps = await ex.select().from(schema.pipelines).where(opts.includeArchived ? undefined : eq(schema.pipelines.isActive, true)).orderBy(asc(schema.pipelines.sort));
  const ss = await ex.select().from(schema.stages).where(eq(schema.stages.isActive, true)).orderBy(asc(schema.stages.sort));
  return ps.map((p) => ({ ...p, stages: ss.filter((s) => s.pipelineId === p.id) }));
}

/**
 * Мʼяке видалення угоди (Журнал правок, рішення 11): зникає з воронки, списків і аналітики,
 * клієнт і переписка лишаються, адміністратор може відновити. Успішні угоди видаляє лише адміністратор.
 */
export async function deleteDeal(ex: Executor, actor: Actor, dealId: string, reason: string, opts: { isAdmin: boolean }) {
  const d = await ex.query.deals.findFirst({ where: eq(schema.deals.id, dealId) });
  if (!d || d.deletedAt) throw notFound("Угоду");
  if (d.status === "won" && !opts.isAdmin) throw new AppError("won_delete_admin_only", "Успішну угоду може видалити лише адміністратор", 403);
  const at = new Date();
  await ex.update(schema.deals).set({ deletedAt: at, deletedByUserId: actor.userId, deleteReason: reason, updatedAt: at }).where(eq(schema.deals.id, dealId));
  await ex.update(schema.tasks).set({ status: "cancelled" }).where(and(eq(schema.tasks.dealId, dealId), eq(schema.tasks.status, "open")));
  await audit(ex, actor, "deal.delete", "deal", dealId, { reason, title: d.title });
}

export async function restoreDeal(ex: Executor, actor: Actor, dealId: string) {
  const d = await ex.query.deals.findFirst({ where: eq(schema.deals.id, dealId) });
  if (!d || !d.deletedAt) throw notFound("Видалену угоду");
  if (d.status === "open") {
    const other = await findOpenDealById(ex, d.clientId, d.pipelineId);
    if (other) throw new AppError("open_deal_exists", "У клієнта вже є відкрита угода в цій воронці. Закрийте її або видаліть, тоді відновіть цю");
  }
  await ex.update(schema.deals).set({ deletedAt: null, deletedByUserId: null, deleteReason: null, updatedAt: new Date() }).where(eq(schema.deals.id, dealId));
  await audit(ex, actor, "deal.restore", "deal", dealId);
}

export async function listDeletedDeals(ex: Executor, limit = 200) {
  return ex.select({ deal: schema.deals, clientName: schema.clients.displayName, pipelineName: schema.pipelines.name })
    .from(schema.deals).innerJoin(schema.clients, eq(schema.clients.id, schema.deals.clientId))
    .innerJoin(schema.pipelines, eq(schema.pipelines.id, schema.deals.pipelineId))
    .where(sql`${schema.deals.deletedAt} is not null and (${schema.deals.customFields} ->> 'mergedIntoDealId') is null`)
    .orderBy(desc(schema.deals.deletedAt)).limit(limit);
}


/**
 * Перенести угоду в іншу воронку (вручну або автоматично). Історія етапів зберігається.
 * expectedStageId - захист від одночасних змін: якщо угоду вже перемістили, повертається конфлікт.
 */
export async function moveDealToPipeline(ex: Executor, actor: Actor, dealId: string, toStageId: string, opts: { reason?: string; expectedStageId?: string; at?: Date } = {}) {
  const d = await ex.query.deals.findFirst({ where: eq(schema.deals.id, dealId) });
  if (!d || d.deletedAt) throw notFound("Угоду");
  if (opts.expectedStageId && opts.expectedStageId !== d.stageId) {
    throw new ConflictError("Угоду вже перемістив інший користувач", { currentStageId: d.stageId });
  }
  const to = await stageById(ex, toStageId);
  if (to.pipelineId === d.pipelineId) return moveDeal(ex, actor, dealId, toStageId, { reason: opts.reason, at: opts.at, lostReason: to.kind === "lost" ? "Скасовано" : null });
  const status = to.kind === "won" ? "won" : to.kind === "lost" ? "lost" : "open";
  if (status === "open") {
    const other = await findOpenDealById(ex, d.clientId, to.pipelineId);
    if (other && other.id !== d.id) throw new AppError("open_deal_exists", "У клієнта вже є відкрита угода в цій воронці");
  }
  const at = opts.at ?? new Date();
  const [u] = await ex.update(schema.deals).set({
    pipelineId: to.pipelineId, stageId: toStageId, status, stageChangedAt: at, updatedAt: at, closedAt: status === "open" ? null : at,
  }).where(eq(schema.deals.id, dealId)).returning();
  await ex.insert(schema.dealStageHistory).values({ dealId, fromStageId: d.stageId, toStageId, byUserId: actor.userId, reason: opts.reason ?? "pipeline", at });
  await audit(ex, actor, "deal.pipeline", "deal", dealId, { fromStage: d.stageId, toStage: toStageId, fromPipeline: d.pipelineId, toPipeline: to.pipelineId });
  return u!;
}

/**
 * Аванс отримано (записи 33, 35): людина стає клієнтом, угода сама переходить у воронку «Продукт» на «Бронь / оплата».
 * Повторна відмітка лише оновлює суму й дату.
 */
export async function markAdvance(ex: Executor, actor: Actor, dealId: string, input: { amountEur: string | null; paidAt?: Date }) {
  const d = await ex.query.deals.findFirst({ where: eq(schema.deals.id, dealId) });
  if (!d || d.deletedAt) throw notFound("Угоду");
  const at = input.paidAt ?? new Date();
  await recordFieldChanges(ex, actor, "deal", dealId, { advanceAmountEur: d.advanceAmountEur, advancePaidAt: d.advancePaidAt?.toISOString() ?? null },
    { advanceAmountEur: input.amountEur, advancePaidAt: at.toISOString() });
  await ex.update(schema.deals).set({ advancePaidAt: at, advanceAmountEur: input.amountEur, updatedAt: new Date() }).where(eq(schema.deals.id, dealId));
  await ex.update(schema.clients).set({ customerSince: sql`coalesce(${schema.clients.customerSince}, ${at.toISOString()}::timestamptz)`, updatedAt: new Date() })
    .where(eq(schema.clients.id, d.clientId));
  const productPid = await pipelineId(ex, PIPELINES.product);
  if (d.pipelineId !== productPid && d.status === "open") {
    await moveDealToPipeline(ex, actor, dealId, await stageId(ex, PIPELINES.product, PRODUCT_STAGE.booking), { reason: "advance_paid", at });
  }
  await audit(ex, actor, "deal.advance", "deal", dealId, { amountEur: input.amountEur });
  return ex.query.deals.findFirst({ where: eq(schema.deals.id, dealId) });
}
