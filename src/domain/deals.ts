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
import type { Permissions } from "../lib/permissions";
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
  return d;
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
  if (st.code === STAGE.newInquiry || st.code === STAGE.subscribed) {
    const pipe = await ex.query.pipelines.findFirst({ where: eq(schema.pipelines.id, d.pipelineId) });
    if (pipe?.code === PIPELINES.main) {
      return moveDeal(ex, { userId }, dealId, await stageId(ex, PIPELINES.main, STAGE.inWork), { reason: "manager_replied", at });
    }
  }
  return d;
}

const DEAL_EDITABLE = ["title", "responsibleUserId", "amountEur", "directionId", "departureId", "inquiryType", "customFields", "lostReason"] as const;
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

export async function markDealRead(ex: Executor, dealId: string) {
  await ex.update(schema.deals).set({ unreadCount: 0 }).where(eq(schema.deals.id, dealId));
}

/** Перелік угод для дошки/списку з урахуванням прав (усі / свої / свої воронки) */
/** Порядок карток у колонці дошки (запис 85): ids - угоди етапу в потрібному порядку зверху вниз */
export async function setBoardOrder(ex: Executor, actor: Actor, stageId: string, ids: string[]) {
  if (!ids.length) return { ok: true };
  await ex.execute(sql`update deals d set board_position = x.pos from unnest(${sql.raw(`ARRAY[${ids.map((i) => `'${i.replace(/[^0-9a-f-]/gi, "")}'`).join(",")}]::uuid[]`)}) with ordinality as x(id, pos)
    where d.id = x.id and d.stage_id = ${stageId} and d.deleted_at is null`);
  await audit(ex, actor, "deal.order", "stage", stageId, { count: ids.length });
  return { ok: true };
}

type ListFilter = {
  pipelineCode?: string; stageId?: string; responsibleUserId?: string; status?: "open" | "won" | "lost";
  inquiryType?: InquiryType; unreadOnly?: boolean; limit?: number; offset?: number; filter?: Filter;
  /** Дошка: відкриті угоди + закриті за останні 30 днів (якщо фільтр не задає статус чи дату) - щоб відкриті не губилися за лімітом */
  board?: boolean;
};

async function listConds(ex: Executor, user: { id: string; permissions: Permissions }, f: ListFilter) {
  const conds: (SQL | undefined)[] = [isNull(schema.deals.deletedAt), ...dealFilterConds(f.filter ?? {})];
  if (f.pipelineCode) conds.push(eq(schema.deals.pipelineId, await pipelineId(ex, f.pipelineCode)));
  if (f.stageId) conds.push(eq(schema.deals.stageId, f.stageId));
  if (f.responsibleUserId) conds.push(eq(schema.deals.responsibleUserId, f.responsibleUserId));
  if (f.status) conds.push(eq(schema.deals.status, f.status));
  if (f.inquiryType) conds.push(eq(schema.deals.inquiryType, f.inquiryType));
  if (f.unreadOnly) conds.push(sql`${schema.deals.unreadCount} > 0`);
  if (f.board && !(f.filter?.status?.length) && !f.filter?.createdFrom && !f.status) {
    conds.push(sql`(${schema.deals.status} = 'open' or coalesce(${schema.deals.closedAt}, ${schema.deals.lastActivityAt}) > now() - interval '30 days')`);
  }
  conds.push(...(await scopeConds(ex, user)));
  return conds;
}

export async function listDeals(ex: Executor, user: { id: string; permissions: Permissions }, f: ListFilter = {}) {
  const conds = await listConds(ex, user, f);
  const rows = await ex.select({
    deal: schema.deals, clientName: schema.clients.displayName, clientAvatar: schema.clients.avatarUrl,
    // Останнє повідомлення переписки (для картки на дошці) і чи чекає клієнт відповіді
    lastText: sql<string | null>`(select m.text from messages m where m.client_id = ${schema.deals.clientId} order by m.sent_at desc limit 1)`,
    lastDir: sql<string | null>`(select m.direction::text from messages m where m.client_id = ${schema.deals.clientId} order by m.sent_at desc limit 1)`,
  })
    .from(schema.deals).innerJoin(schema.clients, eq(schema.clients.id, schema.deals.clientId))
    .where(and(...conds)).orderBy(desc(schema.deals.lastActivityAt))
    .limit(Math.min(f.limit ?? 100, f.board ? 3000 : 500)).offset(f.offset ?? 0);
  // Для дошки додаткові поля угоди (дані Kommo тощо) не потрібні - менше даних по мережі
  return f.board ? rows.map((r) => ({ ...r, deal: { ...r.deal, customFields: {} } })) : rows;
}

/** Відбиток списку угод: дошка опитує його кожні 5 с і тягне весь список лише коли щось змінилось */
export async function dealsStamp(ex: Executor, user: { id: string; permissions: Permissions }, f: ListFilter) {
  const conds = await listConds(ex, user, f);
  const [r] = await ex.select({
    s: sql<string>`count(*) || ':' || coalesce(max(${schema.deals.updatedAt})::text, '') || ':' || coalesce(max(${schema.clients.updatedAt})::text, '') || ':' || coalesce(sum(${schema.deals.unreadCount}), 0)`,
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

export async function dealHistory(ex: Executor, dealId: string) {
  const [stagesH, fields] = await Promise.all([
    ex.select().from(schema.dealStageHistory).where(eq(schema.dealStageHistory.dealId, dealId)).orderBy(asc(schema.dealStageHistory.at)),
    ex.select().from(schema.fieldHistory).where(and(eq(schema.fieldHistory.entity, "deal"), eq(schema.fieldHistory.entityId, dealId))).orderBy(asc(schema.fieldHistory.at)),
  ]);
  return { stages: stagesH, fields };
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
