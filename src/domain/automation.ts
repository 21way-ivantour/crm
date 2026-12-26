/**
 * Автоматичні переходи воронки «Продукт» (запис 35). Запускає фоновий обробник щогодини.
 * - Настала дата початку виїзду → «В турі» + задачі консьєржу на 1-й і 2-й день туру (запис 100).
 * - Наступний день після завершення туру з урахуванням додаткових днів броні (Перу, ПАР: +2/+3) → «Відгук»
 *   + задача консьєржу «Взяти відгук».
 * - 7 днів на «Відгук» → «Повторні продажі» / «База клієнтів».
 * Нагадування про оплати (запис 104) - runPaymentReminders.
 * Кожен перехід пишеться в історію угоди з причиною (видно системним рядком). Додавання в групу Telegram - вручну.
 */
import { and, eq, sql } from "drizzle-orm";
import { schema, type Executor } from "../db/client";
import { SYSTEM } from "./audit";
import { moveDeal, moveDealToPipeline } from "./deals";
import { PIPELINES, PRODUCT_STAGE, RETENTION_FIRST_STAGE, stageId } from "./refs";
import { createTask } from "./tasks";

export const AUTO_REASONS: Record<string, string> = {
  advance_paid: "Аванс отримано - угода перейшла в «Продукт»",
  auto_tour_started: "Почався виїзд - автоматично «В турі»",
  auto_review: "Тур завершився - автоматично «Відгук»",
  auto_retention: "7 днів після запиту відгуку - автоматично в «Повторні продажі»",
  enrolled: "Внесено дані клієнта й оплату - угода перейшла в «Продукт / Оплата»",
  restructure_15_12: "Нова структура воронок (15.12)",
  client_replied: "Клієнт написав знову - угода повернулась у воронку",
  auto_sleeping: "30 днів тиші - автоматично «Сплячі»",
  woke_client: "Клієнт написав - угода повернулась зі «Сплячих»",
  woke_us: "Ми написали клієнту - угода повернулась зі «Сплячих»",
};

/** Кількість додаткових днів із поля броні («+2», «2 дні», «3») */
export function extraDaysOf(v: string | null | undefined): number {
  const m = (v ?? "").match(/\d+/);
  const n = m ? Number(m[0]) : 0;
  return n > 0 && n < 60 ? n : 0;
}

const DAY = 86400_000;

/** Задачі консьєржа: окремої ролі з 19.12 немає (запис 116) - беремо роль «concierge», якщо її створили, інакше booking-менеджера */
async function conciergeUserId(ex: Executor): Promise<string | null> {
  for (const code of ["concierge", "booking"]) {
    const r = await ex.select({ id: schema.users.id }).from(schema.users)
      .innerJoin(schema.roles, eq(schema.roles.id, schema.users.roleId))
      .where(and(eq(schema.roles.code, code), eq(schema.users.isActive, true))).limit(1);
    if (r[0]) return r[0].id;
  }
  return null;
}

export async function runProductAutomation(ex: Executor, now = new Date()) {
  const today = now.toISOString().slice(0, 10);
  const pid = (await ex.query.pipelines.findFirst({ where: eq(schema.pipelines.code, PIPELINES.product) }))?.id;
  if (!pid) return 0;
  const rows = await ex.select({
    id: schema.deals.id, clientId: schema.deals.clientId, stageCode: schema.stages.code, stageId: schema.deals.stageId,
    stageChangedAt: schema.deals.stageChangedAt, responsible: schema.deals.responsibleUserId, title: schema.deals.title,
    start: schema.departures.startDate, end: schema.departures.endDate,
    extra: sql<string | null>`(select max(b.extra_days) from bookings b where b.deal_id = ${schema.deals.id} and b.status <> 'Відміна')`,
  }).from(schema.deals)
    .innerJoin(schema.stages, eq(schema.stages.id, schema.deals.stageId))
    .leftJoin(schema.departures, eq(schema.departures.id, schema.deals.departureId))
    .where(and(eq(schema.deals.pipelineId, pid), eq(schema.deals.status, "open"), sql`${schema.deals.deletedAt} is null`));
  let moved = 0;
  const concierge = await conciergeUserId(ex);
  for (const d of rows) {
    const before = [PRODUCT_STAGE.booking, PRODUCT_STAGE.paidFull, PRODUCT_STAGE.inGroup] as string[]; // останні два - старі етапи
    const reviewDue = d.end ? new Date(new Date(`${d.end}T00:00:00Z`).getTime() + (extraDaysOf(d.extra) + 1) * DAY) : null;
    if ((before.includes(d.stageCode) || d.stageCode === PRODUCT_STAGE.onTour) && reviewDue && now >= reviewDue) {
      await moveDeal(ex, SYSTEM, d.id, await stageId(ex, PIPELINES.product, PRODUCT_STAGE.review), { reason: "auto_review", at: now });
      await createTask(ex, SYSTEM, {
        title: "Консьєрж: взяти відгук після туру (текст або скриншот)", dealId: d.id, clientId: d.clientId, assigneeUserId: concierge ?? d.responsible,
        dueAt: new Date(now.getTime() + 7 * DAY), kind: "auto_review", autoKey: `review:${d.id}`,
      });
      moved++;
    } else if (before.includes(d.stageCode) && d.start && d.start <= today) {
      await moveDeal(ex, SYSTEM, d.id, await stageId(ex, PIPELINES.product, PRODUCT_STAGE.onTour), { reason: "auto_tour_started", at: now });
      const day1 = new Date(`${d.start}T09:00:00Z`);
      await createTask(ex, SYSTEM, {
        title: "Консьєрж: 1-й день туру - написати клієнту, чи все добре", dealId: d.id, clientId: d.clientId, assigneeUserId: concierge ?? d.responsible,
        dueAt: day1 < now ? now : day1, kind: "auto_concierge", autoKey: `concierge:${d.id}`,
      });
      await createTask(ex, SYSTEM, {
        title: "Консьєрж: 2-й день туру - перевірити, як проходить поїздка", dealId: d.id, clientId: d.clientId, assigneeUserId: concierge ?? d.responsible,
        dueAt: new Date(Math.max(day1.getTime() + DAY, now.getTime())), kind: "auto_concierge", autoKey: `concierge2:${d.id}`,
      });
      moved++;
    } else if (d.stageCode === PRODUCT_STAGE.review && now.getTime() - d.stageChangedAt.getTime() >= 7 * DAY) {
      try {
        await moveDealToPipeline(ex, SYSTEM, d.id, await stageId(ex, PIPELINES.retention, RETENTION_FIRST_STAGE), { reason: "auto_retention", at: now });
        moved++;
      } catch { /* у клієнта вже є відкрита угода в «Повторних продажах» - лишаємо як є */ }
    }
  }
  return moved;
}

const PART_LABEL: Record<string, string> = { advance: "аванс", second: "2-й платіж", final: "фінальний платіж" };
export const PAYMENT_REMIND_DAYS = 3;

/**
 * Нагадування про оплати (запис 104): за 3 дні до терміну кожного платежу з плану броні - задача менеджеру,
 * у день прострочення - задача «Прострочено». Платіж вважається сплаченим, якщо сума оплат покриває план до нього включно.
 */
export async function runPaymentReminders(ex: Executor, now = new Date()) {
  const today = now.toISOString().slice(0, 10);
  const soon = new Date(now.getTime() + PAYMENT_REMIND_DAYS * DAY).toISOString().slice(0, 10);
  const rows = await ex.execute(sql`select b.id, b.client_id, b.deal_id, b.plan, b.due_date, b.price_eur, b.manager_user_id,
      b.status, d.responsible_user_id, c.display_name, dep.title as dep_title,
      coalesce((select sum(case when p.type = 'Повернення' then -p.amount_eur else p.amount_eur end) from payments p where p.booking_id = b.id), 0)::float as paid
    from bookings b
    join clients c on c.id = b.client_id
    left join deals d on d.id = b.deal_id
    left join departures dep on dep.id = b.departure_id
    where b.status in ('Очікує оплати', 'Прострочено') and (dep.start_date is null or dep.start_date >= ${today}::date - 30)`) as unknown as {
      id: string; client_id: string; deal_id: string | null; plan: BookingPlanLike | null; due_date: string | null; price_eur: string | null;
      status: string; manager_user_id: string | null; responsible_user_id: string | null; display_name: string; dep_title: string | null; paid: number;
    }[];
  let created = 0;
  for (const b of rows) {
    const parts = planParts(b);
    let cum = 0, overdue = false;
    for (const p of parts) {
      cum += p.amount;
      const left = Math.round((cum - b.paid) * 100) / 100;
      if (left <= 0.005) continue;
      const who = b.responsible_user_id ?? b.manager_user_id;
      const what = `${PART_LABEL[p.key]} ${Math.min(left, p.amount).toLocaleString("uk-UA")} € (${b.display_name}${b.dep_title ? `, ${b.dep_title}` : ""})`;
      if (p.due < today) {
        overdue = true;
        const t = await createTask(ex, SYSTEM, {
          title: `Прострочено ${what} - термін був ${fmtDay(p.due)}`, dealId: b.deal_id, clientId: b.client_id, assigneeUserId: who,
          dueAt: now, kind: "auto_payment", autoKey: `payover:${b.id}:${p.key}:${p.due}`,
        });
        if (t) created++;
      } else if (p.due <= soon) {
        const t = await createTask(ex, SYSTEM, {
          title: `Нагадати про оплату: ${what} до ${fmtDay(p.due)}`, dealId: b.deal_id, clientId: b.client_id, assigneeUserId: who,
          dueAt: now, kind: "auto_payment", autoKey: `payremind:${b.id}:${p.key}:${p.due}`,
        });
        if (t) created++;
      }
    }
    // Термін минув уже після завантаження таблиці - бронь червоніє сама, як у таблиці (запис 149)
    if (overdue && b.status === "Очікує оплати") await ex.execute(sql`update bookings set status = 'Прострочено' where id = ${b.id}::uuid and status = 'Очікує оплати'`);
  }
  return created;
}

type BookingPlanLike = Partial<Record<"advance" | "second" | "final", { amount?: number | null; due?: string | null }>>;
const fmtDay = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}`;

type Part = { key: string; amount: number; due: string };
/** Платежі броні з термінами: план договору, а без нього - вся сума до «Доплати до» */
function planParts(b: { plan: BookingPlanLike | null; due_date: string | null; price_eur: string | null }): Part[] {
  const parts: Part[] = [];
  for (const k of ["advance", "second", "final"] as const) {
    const p = b.plan?.[k];
    if (p?.due && Number(p.amount) > 0) parts.push({ key: k, amount: Number(p.amount), due: p.due });
  }
  if (!parts.length && b.due_date && Number(b.price_eur) > 0) parts.push({ key: "final", amount: Number(b.price_eur), due: b.due_date });
  return parts;
}

/**
 * Автоматичні задачі закриваються самі (запис 151):
 * - про оплату - коли цей платіж надійшов або бронь оплачено чи скасовано; якщо термін перенесли чи настало прострочення, стара знімається (на нове буде своя);
 * - консьєржу про дні туру - коли тур завершився.
 */
export async function closeFinishedTasks(ex: Executor, now = new Date()) {
  const today = now.toISOString().slice(0, 10);
  const rows = await ex.execute(sql`select t.id, t.auto_key, b.id as booking_id, b.status, b.plan, b.due_date, b.price_eur,
      coalesce((select sum(case when p.type = 'Повернення' then -p.amount_eur else p.amount_eur end) from payments p where p.booking_id = b.id), 0)::float as paid
    from tasks t left join bookings b on b.id::text = split_part(t.auto_key, ':', 2)
    where t.status = 'open' and t.kind = 'auto_payment' and t.auto_key is not null`) as unknown as {
      id: string; auto_key: string; booking_id: string | null; status: string | null; plan: BookingPlanLike | null; due_date: string | null; price_eur: string | null; paid: number;
    }[];
  const done: string[] = [], gone: string[] = [];
  for (const t of rows) {
    const [kind, , key, due] = t.auto_key.split(":");
    if (!t.booking_id || t.status === "Відміна") { gone.push(t.id); continue; }
    if (t.status === "Оплачено") { done.push(t.id); continue; }
    const parts = planParts(t);
    const i = parts.findIndex((p) => p.key === key && p.due === due);
    if (i < 0) { gone.push(t.id); continue; }
    const need = parts.slice(0, i + 1).reduce((s, p) => s + p.amount, 0);
    if (need - t.paid <= 0.005) done.push(t.id);
    else if (kind === "payremind" && due! < today) gone.push(t.id);
  }
  const ids = (v: string[]) => sql.join(v.map((x) => sql`${x}::uuid`), sql`, `);
  const at = sql`${now.toISOString()}::timestamptz`;
  if (done.length) await ex.execute(sql`update tasks set status = 'done', completed_at = ${at} where id in (${ids(done)})`);
  if (gone.length) await ex.execute(sql`update tasks set status = 'cancelled', completed_at = ${at} where id in (${ids(gone)})`);
  const over = await ex.execute(sql`update tasks t set status = 'done', completed_at = ${at} from deals d join departures dep on dep.id = d.departure_id
    where t.deal_id = d.id and t.status = 'open' and t.kind = 'auto_concierge' and dep.end_date < ${today}::date returning t.id`) as unknown as unknown[];
  return done.length + gone.length + over.length;
}
