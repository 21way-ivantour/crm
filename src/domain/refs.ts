/** Коди воронок, етапів і системних міток. Назви (українською) задає начальне наповнення (scripts/seed.ts). */
import { and, eq } from "drizzle-orm";
import { schema, type Executor } from "../db/client";
import { AppError } from "../lib/errors";

export const PIPELINES = {
  main: "main", product: "product", retention: "retention", individual: "individual", b2b: "b2b",
} as const;

export const STAGE = {
  subscribed: "subscribed", newInquiry: "new_inquiry", inWork: "in_work", qualification: "qualification",
  followup: "followup", noAnswer: "no_answer", booking: "booking", won: "won", lost: "lost",
  /** Запис 100: «Переписка / консультація» (код лишився від «Фоллоуап») і «База клієнтів» (код від «Не відповідає») */
  conversation: "followup", clientBase: "no_answer",
} as const;

/** Етапи воронки «Продукт» (записи 34, 100): Оплата (код booking) → В турі → Відгук. paidFull, inGroup, won - лише історія */
export const PRODUCT_STAGE = {
  booking: "booking", paidFull: "paid_full", inGroup: "in_group", onTour: "on_tour", review: "review", won: "won", lost: "lost",
} as const;
/** Єдиний етап воронки «Повторні продажі» - «База клієнтів» (запис 100) */
export const RETENTION_FIRST_STAGE = "after_trip";

/** Етапи, з яких нове повідомлення клієнта повертає угоду «В роботу»: «База клієнтів» (перестав відповідати, а тепер написав) */
export const REVIVE_STAGES: string[] = [STAGE.clientBase];

export const SYSTEM_TAGS = {
  cold: "cold", retarget: "retarget", lookalike: "lookalike", repeat: "repeat",
  subscription: "subscription", organic: "organic", site: "site",
} as const;

const cache = new Map<string, string>();
export function clearRefCache() { cache.clear(); }

export async function pipelineId(ex: Executor, code: string): Promise<string> {
  const k = `p:${code}`;
  const hit = cache.get(k);
  if (hit) return hit;
  const p = await ex.query.pipelines.findFirst({ where: eq(schema.pipelines.code, code) });
  if (!p) throw new AppError("config", `Воронку «${code}» не налаштовано`, 500);
  cache.set(k, p.id);
  return p.id;
}

export async function stageId(ex: Executor, pipelineCode: string, stageCode: string): Promise<string> {
  const k = `s:${pipelineCode}:${stageCode}`;
  const hit = cache.get(k);
  if (hit) return hit;
  const pid = await pipelineId(ex, pipelineCode);
  const s = await ex.query.stages.findFirst({ where: and(eq(schema.stages.pipelineId, pid), eq(schema.stages.code, stageCode)) });
  if (!s) throw new AppError("config", `Етап «${stageCode}» не налаштовано`, 500);
  cache.set(k, s.id);
  return s.id;
}

export async function tagId(ex: Executor, code: string): Promise<string | null> {
  const k = `t:${code}`;
  const hit = cache.get(k);
  if (hit) return hit;
  const t = await ex.query.tags.findFirst({ where: eq(schema.tags.code, code) });
  if (!t) return null;
  cache.set(k, t.id);
  return t.id;
}
