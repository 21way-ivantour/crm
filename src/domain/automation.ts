/**
 * Автоматичні переходи воронки «Продукт» (запис 35). Запускає фоновий обробник щогодини.
 * - Настала дата початку виїзду → «В турі» + задача консьєржу.
 * - Минула дата завершення + затримка напрямку (за замовчуванням 3 дні) → «Відгук» + задача «Взяти відгук» на 7 днів.
 * - 7 днів на «Відгук» → «Повторні продажі» / «Після туру».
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
};

const DAY = 86400_000;

async function conciergeUserId(ex: Executor): Promise<string | null> {
  const r = await ex.select({ id: schema.users.id }).from(schema.users)
    .innerJoin(schema.roles, eq(schema.roles.id, schema.users.roleId))
    .where(and(eq(schema.roles.code, "concierge"), eq(schema.users.isActive, true))).limit(1);
  return r[0]?.id ?? null;
}

export async function runProductAutomation(ex: Executor, now = new Date()) {
  const today = now.toISOString().slice(0, 10);
  const pid = (await ex.query.pipelines.findFirst({ where: eq(schema.pipelines.code, PIPELINES.product) }))?.id;
  if (!pid) return 0;
  const rows = await ex.select({
    id: schema.deals.id, clientId: schema.deals.clientId, stageCode: schema.stages.code, stageId: schema.deals.stageId,
    stageChangedAt: schema.deals.stageChangedAt, responsible: schema.deals.responsibleUserId, title: schema.deals.title,
    start: schema.departures.startDate, end: schema.departures.endDate, delay: schema.directions.reviewDelayDays,
  }).from(schema.deals)
    .innerJoin(schema.stages, eq(schema.stages.id, schema.deals.stageId))
    .leftJoin(schema.departures, eq(schema.departures.id, schema.deals.departureId))
    .leftJoin(schema.directions, eq(schema.directions.id, sql`coalesce(${schema.departures.directionId}, ${schema.deals.directionId})`))
    .where(and(eq(schema.deals.pipelineId, pid), eq(schema.deals.status, "open"), sql`${schema.deals.deletedAt} is null`));
  let moved = 0;
  const concierge = await conciergeUserId(ex);
  for (const d of rows) {
    const before = [PRODUCT_STAGE.booking, PRODUCT_STAGE.paidFull, PRODUCT_STAGE.inGroup] as string[];
    const reviewDue = d.end ? new Date(new Date(`${d.end}T00:00:00Z`).getTime() + (d.delay ?? 3) * DAY) : null;
    if ((before.includes(d.stageCode) || d.stageCode === PRODUCT_STAGE.onTour) && reviewDue && now >= reviewDue) {
      await moveDeal(ex, SYSTEM, d.id, await stageId(ex, PIPELINES.product, PRODUCT_STAGE.review), { reason: "auto_review", at: now });
      await createTask(ex, SYSTEM, {
        title: "Взяти відгук після туру", dealId: d.id, clientId: d.clientId, assigneeUserId: d.responsible,
        dueAt: new Date(now.getTime() + 7 * DAY), kind: "auto_review", autoKey: `review:${d.id}`,
      });
      moved++;
    } else if (before.includes(d.stageCode) && d.start && d.start <= today) {
      await moveDeal(ex, SYSTEM, d.id, await stageId(ex, PIPELINES.product, PRODUCT_STAGE.onTour), { reason: "auto_tour_started", at: now });
      await createTask(ex, SYSTEM, {
        title: "Консьєрж: супровід клієнта в турі", dealId: d.id, clientId: d.clientId, assigneeUserId: concierge ?? d.responsible,
        dueAt: now, kind: "auto_concierge", autoKey: `concierge:${d.id}`,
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
