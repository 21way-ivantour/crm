/**
 * Робоче місце клієнта (Журнал правок, блок A): канали клієнта, переписка по каналу або «Уся переписка»,
 * нотатки, системні події (зміна етапу, відповідального, напрямку, обʼєднання, задачі), «Поза воронкою», паспорт.
 */
import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { schema, type Executor } from "../db/client";
import { AppError, notFound } from "../lib/errors";
import { canUseChannel, type Permissions } from "../lib/permissions";
import { getSecret, openValue, sealValue } from "../lib/settings";
import { audit, recordFieldChanges, type Actor } from "./audit";
import { resolveClientId } from "./clients";
import { AUTO_REASONS } from "./automation";

type U = { id: string; permissions: Permissions };

export async function clientConversations(ex: Executor, user: U, clientId: string) {
  const rows = await ex.select({
    conversation: schema.conversations,
    account: { id: schema.channelAccounts.id, name: schema.channelAccounts.name, platform: schema.channelAccounts.platform, ownerUserId: schema.channelAccounts.ownerUserId },
    username: schema.channelIdentities.username,
  }).from(schema.conversations)
    .innerJoin(schema.channelAccounts, eq(schema.channelAccounts.id, schema.conversations.channelAccountId))
    .leftJoin(schema.channelIdentities, eq(schema.channelIdentities.id, schema.conversations.identityId))
    .where(and(eq(schema.conversations.clientId, clientId), isNull(schema.conversations.mergedIntoId)))
    .orderBy(sql`${schema.conversations.lastMessageAt} desc nulls last`);
  return rows.filter((r) => canUseChannel(user.permissions, r.account.id));
}

export type FeedEvent = { id: string; at: Date; kind: string; text: string; userId: string | null };

/** Стрічка: повідомлення (каналу або всі), нотатки, події (лише в «Уся переписка») */
/**
 * Відбиток стрічки клієнта: змінюється, коли з'являється/змінюється повідомлення, нотатка, угода, задача, обʼєднання чи канал.
 * Робоче місце опитує стрічку кожні 3 с - якщо відбиток той самий, важку стрічку не збираємо. Реакції й позначки (meta) звіряємо
 * лише в останніх 60 повідомленнях: решта зміниться на екрані разом з наступною подією.
 */
export async function feedStamp(ex: Executor, clientId: string, conversationId: string | null) {
  const [r] = await ex.execute(sql`select concat_ws('|',
      (select count(*) || ':' || coalesce(max(greatest(m.created_at, m.edited_at, m.deleted_at))::text, '') from messages m
        where m.conversation_id in (select cv.id from conversations cv where cv.client_id = ${clientId})),
      (select md5(coalesce(string_agg(coalesce(x.meta::text, ''), ','), '')) from (select m.meta from messages m
        where m.conversation_id in (select cv.id from conversations cv where cv.client_id = ${clientId}) order by m.sent_at desc limit 60) x),
      (select count(*) || ':' || coalesce(max(greatest(n.created_at, n.deleted_at))::text, '') from notes n where n.client_id = ${clientId}),
      (select count(*) || ':' || coalesce(max(d.updated_at)::text, '') from deals d where d.client_id = ${clientId}),
      (select count(*) || ':' || coalesce(max(greatest(t.created_at, t.completed_at))::text, '') from tasks t where t.client_id = ${clientId}),
      (select count(*) || ':' || coalesce(max(greatest(g.created_at, g.undone_at))::text, '') from client_merges g where g.primary_client_id = ${clientId} or g.merged_client_id = ${clientId}),
      (select string_agg(cv.id::text || coalesce(cv.last_message_at::text, '') || coalesce(cv.history_synced_at::text, '') || coalesce(cv.client_id::text, ''), ',' order by cv.id) from conversations cv where cv.client_id = ${clientId}),
      (select coalesce(max(f.created_at)::text, '') from field_history f where f.entity = 'client' and f.entity_id = ${clientId}),
      ${conversationId ?? ""}::text) as stamp`) as unknown as { stamp: string }[];
  return r?.stamp ?? "";
}

export async function clientFeed(ex: Executor, user: U, rawClientId: string, conversationId: string | null) {
  const clientId = await resolveClientId(ex, rawClientId);
  const convs = await clientConversations(ex, user, clientId);
  const allowed = convs.map((c) => c.conversation.id);
  if (conversationId && !allowed.includes(conversationId)) throw notFound("Діалог");
  const convIds = conversationId ? [conversationId] : allowed;
  const msgs = convIds.length
    ? (await ex.select().from(schema.messages).where(and(inArray(schema.messages.conversationId, convIds), sql`(${schema.messages.meta}->>'dupOf') is null`)).orderBy(desc(schema.messages.sentAt)).limit(conversationId ? 300 : 500)).reverse()
    : [];
  const ids = msgs.map((m) => m.id);
  const atts = ids.length ? await ex.select({ id: schema.attachments.id, messageId: schema.attachments.messageId, kind: schema.attachments.kind, fileName: schema.attachments.fileName, status: schema.attachments.status })
    .from(schema.attachments).where(inArray(schema.attachments.messageId, ids)) : [];
  const notes = await ex.select().from(schema.notes).where(and(eq(schema.notes.clientId, clientId), isNull(schema.notes.deletedAt))).orderBy(asc(schema.notes.createdAt));
  const events = conversationId ? [] : await clientEvents(ex, clientId);
  return {
    clientId,
    kommoLeads: convs.length ? [] : await kommoLeadLinks(ex, clientId),
    conversations: convs,
    messages: msgs.map((m) => ({ ...m, attachments: atts.filter((a) => a.messageId === m.id) })),
    notes,
    events,
  };
}

/**
 * Клієнт з Kommo без переписки в CRM (записи 95, 129): посилання на його угоди в Kommo, де ця переписка лишилась.
 */
async function kommoLeadLinks(ex: Executor, clientId: string) {
  const rows = await ex.execute(sql`select id from (select custom_fields->'kommo'->>'leadId' as id, created_at from deals
      where client_id = ${clientId} and deleted_at is null and custom_fields->'kommo'->>'leadId' is not null
      union all select l.lead_id::text, l.created_at from kommo_contacts k join kommo_leads l on l.contact_id = k.contact_id where k.client_id = ${clientId}) x
    group by id order by max(created_at) desc limit 5`) as unknown as { id: string }[];
  if (!rows.length) return [];
  const raw = (await getSecret("KOMMO_DOMAIN")) || "ivantour.kommo.com";
  const host = raw.replace(/^https?:\/\//, "").replace(/\/.*$/, "").trim();
  if (!/^[a-z0-9-]+\.(kommo|amocrm)\.(com|ru)$/i.test(host)) return [];
  return rows.map((r) => ({ leadId: r.id, url: `https://${host}/leads/detail/${encodeURIComponent(r.id)}` }));
}

/** «Бронь → В турі»; якщо змінилась воронка - з назвами воронок */
function stageLabel(stages: { id: string; name: string; pipelineId: string; pipeline: string }[], from: string, to: string) {
  const a = stages.find((s) => s.id === from);
  const b = stages.find((s) => s.id === to);
  if (a && b && a.pipelineId !== b.pipelineId) return `${a.name} («${a.pipeline}») → ${b.name} («${b.pipeline}»)`;
  return `${a?.name ?? "—"} → ${b?.name ?? "—"}`;
}

const FIELD_LABEL: Record<string, string> = { responsibleUserId: "Відповідальний", directionId: "Напрямок", departureId: "Виїзд", amountEur: "Сума" };

/** Системні події клієнта для хронології «Уся переписка» (рішення 5) */
export async function clientEvents(ex: Executor, clientId: string): Promise<FeedEvent[]> {
  const deals = await ex.select({ id: schema.deals.id, title: schema.deals.title, createdAt: schema.deals.createdAt, deletedAt: schema.deals.deletedAt, deletedByUserId: schema.deals.deletedByUserId, deleteReason: schema.deals.deleteReason, customFields: schema.deals.customFields })
    .from(schema.deals).where(eq(schema.deals.clientId, clientId));
  const dealIds = deals.map((d) => d.id);
  const out: FeedEvent[] = [];
  const [users, dirs, deps, stages] = await Promise.all([
    ex.select({ id: schema.users.id, name: schema.users.fullName }).from(schema.users),
    ex.select({ id: schema.directions.id, name: schema.directions.name }).from(schema.directions),
    ex.select({ id: schema.departures.id, name: schema.departures.title }).from(schema.departures),
    ex.select({ id: schema.stages.id, name: schema.stages.name, pipelineId: schema.stages.pipelineId, pipeline: sql<string>`(select p.name from pipelines p where p.id = ${schema.stages.pipelineId})` }).from(schema.stages),
  ]);
  const nm = (list: { id: string; name: string }[], v: unknown) => (typeof v === "string" ? list.find((x) => x.id === v)?.name ?? "—" : "—");
  if (dealIds.length) {
    const hist = await ex.select().from(schema.dealStageHistory).where(inArray(schema.dealStageHistory.dealId, dealIds));
    for (const h of hist) {
      const title = deals.find((d) => d.id === h.dealId)?.title ?? "Угода";
      out.push({
        id: `st-${h.id}`, at: h.at, userId: h.byUserId, kind: h.fromStageId ? "stage" : "deal_created",
        text: h.fromStageId
          ? `Етап угоди «${title}»: ${stageLabel(stages, h.fromStageId, h.toStageId)}${AUTO_REASONS[h.reason ?? ""] ? `. ${AUTO_REASONS[h.reason!]}` : h.reason === "manual_pipeline" ? ". Перенесено в іншу воронку" : ""}`
          : `Створено угоду «${title}» (${nm(stages, h.toStageId)})`,
      });
    }
    const fh = await ex.select().from(schema.fieldHistory).where(and(eq(schema.fieldHistory.entity, "deal"), inArray(schema.fieldHistory.entityId, dealIds),
      inArray(schema.fieldHistory.field, Object.keys(FIELD_LABEL))));
    for (const f of fh) {
      const list = f.field === "responsibleUserId" ? users : f.field === "directionId" ? dirs : f.field === "departureId" ? deps : null;
      const v = (x: unknown) => (list ? nm(list, x) : x == null ? "—" : `${x} €`);
      out.push({ id: `fh-${f.id}`, at: f.at, userId: f.userId, kind: "field", text: `${FIELD_LABEL[f.field]}: ${v(f.oldValue)} → ${v(f.newValue)}` });
    }
    for (const d of deals) {
      if (d.deletedAt && !(d.customFields as Record<string, unknown>)?.mergedIntoDealId) {
        out.push({ id: `del-${d.id}`, at: d.deletedAt, userId: d.deletedByUserId, kind: "deal_deleted", text: `Угоду «${d.title}» видалено${d.deleteReason ? `: ${d.deleteReason}` : ""}` });
      }
    }
  }
  const cfh = await ex.select().from(schema.fieldHistory).where(and(eq(schema.fieldHistory.entity, "client"), eq(schema.fieldHistory.entityId, clientId), eq(schema.fieldHistory.field, "responsibleUserId")));
  for (const f of cfh) out.push({ id: `cf-${f.id}`, at: f.at, userId: f.userId, kind: "field", text: `Відповідальний за клієнта: ${nm(users, f.oldValue)} → ${nm(users, f.newValue)}` });
  const merges = await ex.select().from(schema.clientMerges).where(or(eq(schema.clientMerges.primaryClientId, clientId), eq(schema.clientMerges.mergedClientId, clientId)));
  for (const m of merges) {
    out.push({ id: `mg-${m.id}`, at: m.createdAt, userId: m.byUserId, kind: "merge", text: `Обʼєднано картки клієнта (${m.reason})` });
    if (m.undoneAt) out.push({ id: `mgu-${m.id}`, at: m.undoneAt, userId: null, kind: "merge", text: "Обʼєднання карток скасовано" });
  }
  const tasks = await ex.select().from(schema.tasks).where(and(eq(schema.tasks.clientId, clientId), eq(schema.tasks.kind, "manual")));
  for (const t of tasks) {
    out.push({ id: `tk-${t.id}`, at: t.createdAt, userId: t.createdByUserId, kind: "task", text: `Задача: ${t.title}${t.dueAt ? ` (до ${t.dueAt.toLocaleDateString("uk-UA")})` : ""}` });
    if (t.completedAt) out.push({ id: `tkd-${t.id}`, at: t.completedAt, userId: t.assigneeUserId, kind: "task", text: `Виконано задачу: ${t.title}` });
  }
  const audits = await ex.select().from(schema.auditLog).where(and(eq(schema.auditLog.entity, "client"), eq(schema.auditLog.entityId, clientId), inArray(schema.auditLog.action, ["client.exclude", "client.include"])));
  for (const a of audits) out.push({ id: `au-${a.id}`, at: a.at, userId: a.userId, kind: "exclude", text: a.action === "client.exclude" ? "Позначено «Поза воронкою»" : "Повернуто у воронку" });
  return out.sort((a, b) => a.at.getTime() - b.at.getTime());
}

export async function addNote(ex: Executor, actor: Actor, input: { clientId: string; conversationId?: string | null; dealId?: string | null; text: string }) {
  const text = input.text.trim();
  if (!text) throw new AppError("note_empty", "Нотатка порожня");
  const clientId = await resolveClientId(ex, input.clientId);
  if (input.conversationId) {
    const c = await ex.query.conversations.findFirst({ where: eq(schema.conversations.id, input.conversationId) });
    if (!c || c.clientId !== clientId) throw notFound("Діалог");
  }
  const [n] = await ex.insert(schema.notes).values({ clientId, conversationId: input.conversationId ?? null, dealId: input.dealId ?? null, text, authorUserId: actor.userId }).returning();
  await audit(ex, actor, "note.create", "client", clientId, { noteId: n!.id });
  return n!;
}

export async function deleteNote(ex: Executor, actor: Actor, noteId: string, opts: { isAdmin: boolean }) {
  const n = await ex.query.notes.findFirst({ where: eq(schema.notes.id, noteId) });
  if (!n || n.deletedAt) throw notFound("Нотатку");
  if (n.authorUserId !== actor.userId && !opts.isAdmin) throw new AppError("note_not_yours", "Видалити можна лише свою нотатку", 403);
  await ex.update(schema.notes).set({ deletedAt: new Date() }).where(eq(schema.notes.id, noteId));
  await audit(ex, actor, "note.delete", "client", n.clientId, { noteId });
}

/** «Поза воронкою» (рішення 14): відкриті угоди ховаються разом із клієнтом, угоди не створюються */
export async function setExcluded(ex: Executor, actor: Actor, rawClientId: string, on: boolean, reason?: string | null) {
  const clientId = await resolveClientId(ex, rawClientId);
  const c = await ex.query.clients.findFirst({ where: eq(schema.clients.id, clientId) });
  if (!c || c.deletedAt) throw notFound("Клієнта");
  if (on === !!c.excludedAt) return c;
  const [u] = await ex.update(schema.clients).set(on
    ? { excludedAt: new Date(), excludedByUserId: actor.userId, excludedReason: reason?.trim() || null, updatedAt: new Date() }
    : { excludedAt: null, excludedByUserId: null, excludedReason: null, updatedAt: new Date() }).where(eq(schema.clients.id, clientId)).returning();
  if (on) {
    await ex.update(schema.tasks).set({ status: "cancelled" })
      .where(and(eq(schema.tasks.clientId, clientId), eq(schema.tasks.status, "open"), eq(schema.tasks.kind, "reply")));
  }
  await audit(ex, actor, on ? "client.exclude" : "client.include", "client", clientId, { reason: reason ?? null });
  return u!;
}

export type Passport = { fullNameLatin?: string; series?: string; number?: string; issuedAt?: string; validUntil?: string; issuedBy?: string; nationality?: string };

/** Паспортні дані: у базі лише зашифровано (ключ FILES_ENCRYPTION_KEY), видно тільки з правом «Паспорти» */
export function readPassport(customFields: unknown): Passport | null {
  const enc = (customFields as Record<string, unknown> | null)?.passportEnc;
  if (typeof enc !== "string") return null;
  try { return JSON.parse(openValue(enc)) as Passport; } catch { return null; }
}

export async function savePassport(ex: Executor, actor: Actor, rawClientId: string, p: Passport | null) {
  const clientId = await resolveClientId(ex, rawClientId);
  const c = await ex.query.clients.findFirst({ where: eq(schema.clients.id, clientId) });
  if (!c) throw notFound("Клієнта");
  const cf = { ...((c.customFields as Record<string, unknown>) ?? {}) };
  const clean = p ? Object.fromEntries(Object.entries(p).filter(([, v]) => typeof v === "string" && v.trim())) : {};
  if (Object.keys(clean).length) cf.passportEnc = sealValue(JSON.stringify(clean)); else delete cf.passportEnc;
  const valid = typeof clean.validUntil === "string" && /^\d{4}-\d{2}-\d{2}$/.test(clean.validUntil) ? clean.validUntil : null;
  await ex.update(schema.clients).set({ customFields: cf, passportValidUntil: valid, updatedAt: new Date() }).where(eq(schema.clients.id, clientId));
  // У журнал - лише факт зміни, без значень
  await recordFieldChanges(ex, actor, "client", clientId, { passport: c.customFields && (c.customFields as Record<string, unknown>).passportEnc ? "є" : null }, { passport: Object.keys(clean).length ? "змінено" : null });
  await audit(ex, actor, "client.passport", "client", clientId);
}
