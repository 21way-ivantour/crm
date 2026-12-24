/** Задачі менеджерів: ручні та автоматичні (з ключем, щоб не дублювались) */
import { and, eq, isNull, lt, sql, type SQL } from "drizzle-orm";
import { schema, type Executor } from "../db/client";
import { notFound } from "../lib/errors";
import { audit, recordFieldChanges, type Actor } from "./audit";

export async function createTask(ex: Executor, actor: Actor, t: {
  title: string; description?: string | null; dueAt?: Date | null; assigneeUserId?: string | null;
  clientId?: string | null; dealId?: string | null; kind?: string; autoKey?: string | null;
}) {
  const ins = await ex.insert(schema.tasks).values({
    title: t.title, description: t.description ?? null, dueAt: t.dueAt ?? null, assigneeUserId: t.assigneeUserId ?? actor.userId,
    createdByUserId: actor.userId, clientId: t.clientId ?? null, dealId: t.dealId ?? null, kind: t.kind ?? "manual", autoKey: t.autoKey ?? null,
  }).onConflictDoNothing().returning();
  if (ins[0]) await audit(ex, actor, "task.create", "task", ins[0].id);
  return ins[0] ?? null;
}

export async function updateTask(ex: Executor, actor: Actor, id: string, patch: { title?: string; description?: string | null; dueAt?: Date | null; assigneeUserId?: string | null; status?: "open" | "done" | "cancelled" }) {
  const t = await ex.query.tasks.findFirst({ where: eq(schema.tasks.id, id) });
  if (!t) throw notFound("Задачу");
  const set: Record<string, unknown> = { ...patch };
  if (patch.status === "done" && t.status !== "done") set.completedAt = new Date();
  if (patch.status === "open") set.completedAt = null;
  const [u] = await ex.update(schema.tasks).set(set).where(eq(schema.tasks.id, id)).returning();
  await recordFieldChanges(ex, actor, "task", id, t as Record<string, unknown>, patch as Record<string, unknown>);
  return u!;
}

export async function listTasks(ex: Executor, f: { assigneeUserId?: string; status?: "open" | "done" | "cancelled"; overdue?: boolean; clientId?: string; dealId?: string; limit?: number; dueFrom?: Date; dueTo?: Date }) {
  const conds: (SQL | undefined)[] = [];
  if (f.dueFrom) conds.push(sql`${schema.tasks.dueAt} >= ${f.dueFrom.toISOString()}::timestamptz`);
  if (f.dueTo) conds.push(sql`${schema.tasks.dueAt} <= ${f.dueTo.toISOString()}::timestamptz`);
  if (f.assigneeUserId) conds.push(eq(schema.tasks.assigneeUserId, f.assigneeUserId));
  if (f.status) conds.push(eq(schema.tasks.status, f.status));
  if (f.overdue) conds.push(and(eq(schema.tasks.status, "open"), lt(schema.tasks.dueAt, new Date())));
  if (f.clientId) conds.push(eq(schema.tasks.clientId, f.clientId));
  if (f.dealId) conds.push(eq(schema.tasks.dealId, f.dealId));
  return ex.select().from(schema.tasks).where(and(...conds)).orderBy(sql`${schema.tasks.dueAt} asc nulls last`).limit(Math.min(f.limit ?? 200, 500));
}

/**
 * Автоматичні задачі (запускає фоновий обробник):
 * - клієнт написав і чекає відповіді (deals.asked_at) довше N хвилин → «Відповісти клієнту» відповідальному;
 * - день народження клієнта сьогодні → «Привітати з днем народження».
 */
export async function generateAutoTasks(ex: Executor, now = new Date(), waitMinutes = 30) {
  let created = 0;
  const waiting = await ex.select({ clientId: schema.deals.clientId, dealId: schema.deals.id, askedAt: schema.deals.askedAt, who: sql<string | null>`coalesce(${schema.deals.responsibleUserId}, ${schema.clients.responsibleUserId})` })
    .from(schema.deals)
    .innerJoin(schema.clients, eq(schema.clients.id, schema.deals.clientId))
    .where(and(
      eq(schema.deals.status, "open"), isNull(schema.deals.deletedAt), isNull(schema.clients.excludedAt),
      sql`${schema.deals.askedAt} < ${new Date(now.getTime() - waitMinutes * 60_000).toISOString()}::timestamptz`,
      sql`${schema.deals.askedAt} > ${new Date(now.getTime() - 7 * 86400_000).toISOString()}::timestamptz`,
      sql`not exists (select 1 from tasks t where t.client_id = ${schema.deals.clientId} and t.kind = 'reply' and t.status = 'open')`,
    )).limit(500);
  for (const w of waiting) {
    const t = await createTask(ex, { userId: null }, {
      title: "Відповісти клієнту", kind: "reply", clientId: w.clientId, dealId: w.dealId, assigneeUserId: w.who,
      dueAt: now, autoKey: `reply:${w.clientId}:${w.askedAt!.toISOString()}`,
    });
    if (t) created++;
  }
  const md = `${String(now.getUTCMonth() + 1).padStart(2, "0")}-${String(now.getUTCDate()).padStart(2, "0")}`;
  const bdays = await ex.select().from(schema.clients)
    .where(and(isNull(schema.clients.deletedAt), isNull(schema.clients.excludedAt), sql`to_char(${schema.clients.birthDate}, 'MM-DD') = ${md}`)).limit(500);
  for (const c of bdays) {
    const t = await createTask(ex, { userId: null }, {
      title: `Привітати з днем народження: ${c.displayName}`, kind: "birthday", clientId: c.id, assigneeUserId: c.responsibleUserId,
      dueAt: now, autoKey: `bday:${c.id}:${now.getUTCFullYear()}`,
    });
    if (t) created++;
  }
  // Відповідь уже дано - автоматичну задачу «Відповісти» закриваємо
  await ex.execute(sql`update tasks t set status = 'done', completed_at = now() where t.kind = 'reply' and t.status = 'open'
    and not exists (select 1 from deals d where d.client_id = t.client_id and d.status = 'open' and d.deleted_at is null and (d.asked_at is not null or d.signals_at is null))`);
  return created;
}


// ---------- Шаблони задач (Журнал правок, запис 10) ----------
export async function listTaskTemplates(ex: Executor, includeInactive = false) {
  return ex.select().from(schema.taskTemplates).where(includeInactive ? undefined : eq(schema.taskTemplates.isActive, true))
    .orderBy(schema.taskTemplates.sort, schema.taskTemplates.createdAt);
}

export async function saveTaskTemplates(ex: Executor, actor: Actor, items: { id?: string | null; title: string; dueInMinutes: number | null }[]) {
  const cur = await listTaskTemplates(ex, true);
  const keep = new Set(items.map((i) => i.id).filter(Boolean));
  for (const c of cur) if (!keep.has(c.id) && c.isActive) await ex.update(schema.taskTemplates).set({ isActive: false }).where(eq(schema.taskTemplates.id, c.id));
  for (const [i, t] of items.entries()) {
    const title = t.title.trim();
    if (!title) continue;
    if (t.id) await ex.update(schema.taskTemplates).set({ title, dueInMinutes: t.dueInMinutes, sort: i, isActive: true }).where(eq(schema.taskTemplates.id, t.id));
    else await ex.insert(schema.taskTemplates).values({ title, dueInMinutes: t.dueInMinutes, sort: i });
  }
  await audit(ex, actor, "task_templates.save", "task_templates", undefined, { count: items.length });
  return listTaskTemplates(ex);
}

/** Задача «написати ще раз»: перший шаблон і кнопки «Сьогодні» */
export const FOLLOW_UP = "Повторний доторк";
export const DEFAULT_TASK_TEMPLATES = [
  { title: FOLLOW_UP, dueInMinutes: 1440 },
  { title: "Нагадати про пропозицію", dueInMinutes: 2880 },
  { title: "Написати наступного дня", dueInMinutes: 1440 },
  { title: "Передзвонити", dueInMinutes: 120 },
  { title: "Нагадати про оплату", dueInMinutes: 4320 },
];

export async function seedTaskTemplates(ex: Executor) {
  const n = await ex.select({ n: sql<number>`count(*)::int` }).from(schema.taskTemplates);
  if ((n[0]?.n ?? 0) > 0) return;
  await ex.insert(schema.taskTemplates).values(DEFAULT_TASK_TEMPLATES.map((t, i) => ({ ...t, sort: i })));
}
