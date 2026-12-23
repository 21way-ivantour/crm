/**
 * Налаштування воронок (Журнал правок, запис 20, рішення 16): назва, етапи (назва, колір, порядок, тип),
 * нові воронки, архів. Код етапу не змінюється при перейменуванні - історія і аналітика зберігаються.
 */
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { schema, type Executor } from "../db/client";
import { AppError, notFound } from "../lib/errors";
import { audit, type Actor } from "./audit";
import { PIPELINES, PRODUCT_STAGE, RETENTION_FIRST_STAGE, STAGE, clearRefCache } from "./refs";

/** Етапи, на які спирається автоматика: перейменувати й перефарбувати можна, видалити - ні */
export const PROTECTED_STAGES: string[] = [STAGE.subscribed, STAGE.newInquiry, STAGE.inWork, STAGE.qualification, STAGE.conversation, STAGE.sleeping, STAGE.clientBase, STAGE.won, STAGE.lost];
export const isProtectedStage = (pipelineCode: string, stageCode: string) =>
  stageCode === STAGE.won || stageCode === STAGE.lost || (pipelineCode === PIPELINES.main && PROTECTED_STAGES.includes(stageCode))
  || (pipelineCode === PIPELINES.product && (Object.values(PRODUCT_STAGE) as string[]).includes(stageCode))
  || (pipelineCode === PIPELINES.retention && stageCode === RETENTION_FIRST_STAGE);

const code = (p: string) => `${p}_${randomBytes(4).toString("hex")}`;

export async function createPipeline(ex: Executor, actor: Actor, input: { name: string; copyFromCode?: string | null }) {
  const name = input.name.trim();
  if (!name) throw new AppError("name_required", "Вкажіть назву воронки");
  const max = await ex.select({ m: sql<number>`coalesce(max(sort), 0)::int` }).from(schema.pipelines);
  const [p] = await ex.insert(schema.pipelines).values({ code: code("p"), name, sort: (max[0]?.m ?? 0) + 1 }).returning();
  let stages: { name: string; kind: "open" | "won" | "lost"; color: string | null }[] = [
    { name: "Нове звернення", kind: "open", color: "#3B82F6" },
    { name: "В роботі", kind: "open", color: "#6366F1" },
    { name: "Успішно", kind: "won", color: "#22C55E" },
    { name: "Відмова", kind: "lost", color: "#EF4444" },
  ];
  if (input.copyFromCode) {
    const src = await ex.query.pipelines.findFirst({ where: eq(schema.pipelines.code, input.copyFromCode) });
    if (src) {
      const ss = await ex.select().from(schema.stages).where(and(eq(schema.stages.pipelineId, src.id), eq(schema.stages.isActive, true))).orderBy(asc(schema.stages.sort));
      if (ss.length) stages = ss.map((s) => ({ name: s.name, kind: s.kind, color: s.color }));
    }
  }
  const used = new Set<string>();
  const stageCode = (k: string) => {
    const c = k === "won" ? STAGE.won : k === "lost" ? STAGE.lost : null;
    if (c && !used.has(c)) { used.add(c); return c; }
    return code("s");
  };
  await ex.insert(schema.stages).values(stages.map((s, i) => ({
    pipelineId: p!.id, code: stageCode(s.kind), name: s.name, kind: s.kind, color: s.color, sort: i * 10,
  })));
  await audit(ex, actor, "pipeline.create", "pipeline", p!.id, { name, copyFrom: input.copyFromCode ?? null });
  return p!;
}

export async function updatePipeline(ex: Executor, actor: Actor, id: string, patch: { name?: string; isActive?: boolean }) {
  const p = await ex.query.pipelines.findFirst({ where: eq(schema.pipelines.id, id) });
  if (!p) throw notFound("Воронку");
  if (patch.isActive === false) {
    if (p.code === PIPELINES.main) throw new AppError("main_pipeline", "Головну воронку «Продажі» не можна прибрати в архів: у неї автоматично падають нові звернення");
    const open = await ex.select({ n: sql<number>`count(*)::int` }).from(schema.deals)
      .where(and(eq(schema.deals.pipelineId, id), eq(schema.deals.status, "open"), isNull(schema.deals.deletedAt)));
    if ((open[0]?.n ?? 0) > 0) throw new AppError("pipeline_has_open", `У воронці ${open[0]!.n} відкритих угод. Перенесіть або закрийте їх, тоді воронку можна прибрати в архів`);
  }
  const set: Record<string, unknown> = {};
  if (patch.name !== undefined) { if (!patch.name.trim()) throw new AppError("name_required", "Вкажіть назву воронки"); set.name = patch.name.trim(); }
  if (patch.isActive !== undefined) set.isActive = patch.isActive;
  if (!Object.keys(set).length) return p;
  const [u] = await ex.update(schema.pipelines).set(set).where(eq(schema.pipelines.id, id)).returning();
  await audit(ex, actor, "pipeline.update", "pipeline", id, { before: { name: p.name, isActive: p.isActive }, after: set });
  return u!;
}

export type StageInput = { id?: string | null; name: string; color?: string | null; kind: "open" | "won" | "lost" };

/**
 * Зберегти етапи воронки цілим списком (порядок = порядок у списку).
 * Етапи, яких немає в списку, приховуються - лише якщо на них немає угод і це не системний етап.
 */
export async function saveStages(ex: Executor, actor: Actor, pipelineId: string, input: StageInput[]) {
  const p = await ex.query.pipelines.findFirst({ where: eq(schema.pipelines.id, pipelineId) });
  if (!p) throw notFound("Воронку");
  if (!input.length) throw new AppError("no_stages", "У воронці має бути хоча б один етап");
  if (input.some((s) => !s.name.trim())) throw new AppError("stage_name", "У кожного етапу має бути назва");
  if (!input.some((s) => s.kind === "open")) throw new AppError("no_open_stage", "Потрібен хоча б один робочий етап");
  const current = await ex.select().from(schema.stages).where(and(eq(schema.stages.pipelineId, pipelineId), eq(schema.stages.isActive, true)));
  const keepIds = new Set(input.map((s) => s.id).filter((x): x is string => !!x));
  const removed = current.filter((s) => !keepIds.has(s.id));
  for (const s of removed) {
    if (isProtectedStage(p.code, s.code)) throw new AppError("stage_protected", `Етап «${s.name}» використовує автоматика CRM - його можна перейменувати, але не видалити`);
    const n = await ex.select({ n: sql<number>`count(*)::int` }).from(schema.deals).where(and(eq(schema.deals.stageId, s.id), isNull(schema.deals.deletedAt)));
    if ((n[0]?.n ?? 0) > 0) throw new AppError("stage_has_deals", `На етапі «${s.name}» є угоди (${n[0]!.n}). Спершу перенесіть їх на інший етап`);
  }
  for (const s of input) {
    if (!s.id) continue;
    const cur = current.find((c) => c.id === s.id);
    if (!cur) throw new AppError("stage_unknown", "Етап не належить цій воронці");
    if (isProtectedStage(p.code, cur.code) && cur.kind !== s.kind) throw new AppError("stage_protected_kind", `У системного етапу «${cur.name}» не можна змінити тип`);
  }
  if (removed.length) await ex.update(schema.stages).set({ isActive: false }).where(inArray(schema.stages.id, removed.map((s) => s.id)));
  for (const [i, s] of input.entries()) {
    const vals = { name: s.name.trim(), color: s.color ?? null, kind: s.kind, sort: i * 10 };
    if (s.id) await ex.update(schema.stages).set(vals).where(eq(schema.stages.id, s.id));
    else await ex.insert(schema.stages).values({ ...vals, pipelineId, code: code("s") });
  }
  clearRefCache();
  await audit(ex, actor, "pipeline.stages", "pipeline", pipelineId, {
    before: current.map((s) => ({ id: s.id, name: s.name, color: s.color, kind: s.kind })),
    after: input.map((s) => ({ id: s.id ?? null, name: s.name, color: s.color ?? null, kind: s.kind })),
  });
  return ex.select().from(schema.stages).where(and(eq(schema.stages.pipelineId, pipelineId), eq(schema.stages.isActive, true))).orderBy(asc(schema.stages.sort));
}
