/**
 * Начальне наповнення: ролі, воронки й етапи (українською), системні мітки, напрямки й виїзди з таблиці бронювань.
 * Повторний запуск безпечний: існуючі записи не дублюються і не перезаписуються (крім довідника виїздів).
 */
import { and, eq, sql } from "drizzle-orm";
import { schema, type Executor } from "../db/client";
import { DEFAULT_ROLES } from "../lib/permissions";
import { DIRECTIONS, directionCodeByName } from "../seed-data/directions";
import { CRM_DEPARTURES, DEPARTURES } from "../seed-data/departures";
import { clearRefCache } from "./refs";
import { clearDirectionCache } from "./touchpoints";
import { seedTaskTemplates } from "./tasks";

/**
 * Воронки (запис 100, 15.12): «Продажі» - до кваліфікації й консультації, «База клієнтів» - ті, хто перестав відповідати.
 * Аванс → «Продукт» (Оплата → В турі → Відгук) → через тиждень «Повторні продажі / База клієнтів».
 * active: false - етап лише для історії (закриті угоди, автоматика Kommo), на дошці не показується.
 */
export const PIPELINE_DEFS: { code: string; name: string; active?: boolean; stages: { code: string; name: string; kind?: "open" | "won" | "lost"; color?: string; active?: boolean }[] }[] = [
  {
    code: "main", name: "Продажі", stages: [
      { code: "subscribed", name: "Підписався", color: "#9CA3AF" },
      { code: "new_inquiry", name: "Нове звернення", color: "#3B82F6" },
      { code: "in_work", name: "В роботі", color: "#6366F1" },
      { code: "qualification", name: "Кваліфікація", color: "#8B5CF6" },
      { code: "followup", name: "Переписка / консультація", color: "#F59E0B" },
      { code: "sleeping", name: "Сплячі", color: "#A8A29E" },
      { code: "no_answer", name: "База клієнтів", color: "#94A3B8" },
      { code: "booking", name: "Бронь", color: "#14B8A6", active: false },
      { code: "won", name: "Успішно", kind: "won", color: "#22C55E", active: false },
      { code: "lost", name: "Відмова", kind: "lost", color: "#EF4444" },
    ],
  },
  {
    code: "product", name: "Продукт", stages: [
      { code: "booking", name: "Оплата", color: "#00625B" },
      { code: "paid_full", name: "Повна оплата", color: "#14B8A6", active: false },
      { code: "in_group", name: "В групі", color: "#3B82F6", active: false },
      { code: "on_tour", name: "В турі", color: "#FF8336" },
      { code: "review", name: "Відгук", color: "#8B5CF6" },
      { code: "won", name: "Завершено", kind: "won", color: "#22C55E", active: false },
      { code: "lost", name: "Скасовано", kind: "lost", color: "#EF4444" },
    ],
  },
  {
    code: "retention", name: "Повторні продажі", stages: [
      { code: "after_trip", name: "База клієнтів", color: "#00625B" },
      { code: "won", name: "Успішно", kind: "won", active: false },
      { code: "lost", name: "Відмова", kind: "lost" },
    ],
  },
  {
    code: "individual", name: "Індивідуальні тури", active: false, stages: [
      { code: "new_inquiry", name: "Нове звернення" },
      { code: "in_work", name: "В роботі" },
      { code: "won", name: "Успішно", kind: "won" },
      { code: "lost", name: "Відмова", kind: "lost" },
    ],
  },
  {
    code: "b2b", name: "B2B-партнери", active: false, stages: [
      { code: "new_inquiry", name: "Нове звернення" },
      { code: "won", name: "Успішно", kind: "won" },
      { code: "lost", name: "Відмова", kind: "lost" },
    ],
  },
];

export const TAG_DEFS = [
  { code: "cold", name: "Холодна реклама", group: "Джерело", color: "#60A5FA" },
  { code: "retarget", name: "Ретаргет", group: "Джерело", color: "#A78BFA" },
  { code: "lookalike", name: "Схожа аудиторія", group: "Джерело", color: "#818CF8" },
  { code: "subscription", name: "Підписка", group: "Джерело", color: "#9CA3AF" },
  { code: "organic", name: "Органіка", group: "Джерело", color: "#34D399" },
  { code: "threads", name: "Threads", group: "Джерело", color: "#111827" },
  { code: "site", name: "Сайт", group: "Джерело", color: "#FBBF24" },
  { code: "comment", name: "Коментар", group: "Джерело", color: "#FF8336" },
  { code: "outbound", name: "Менеджер написав першим", group: "Джерело", color: "#94A3B8" },
  { code: "mailing", name: "Розсилка", group: "Джерело", color: "#0EA5E9" },
  { code: "repeat", name: "Повторне звернення", group: "Клієнт", color: "#F472B6" },
  { code: "family", name: "Сімʼя", group: "Клієнт", color: "#FB7185" },
  { code: "vip", name: "VIP", group: "Клієнт", color: "#F59E0B" },
];

export async function seedReference(ex: Executor) {
  for (const r of DEFAULT_ROLES) {
    await ex.insert(schema.roles).values({ code: r.code, name: r.name, permissions: r.permissions, isSystem: true }).onConflictDoNothing();
    // Міграція 0020 позначила ролі для оновлення до нових пресетів (запис 116) - заповнюємо один раз
    await ex.update(schema.roles).set({ name: r.name, permissions: r.permissions, updatedAt: new Date() })
      .where(sql`${schema.roles.code} = ${r.code} and ${schema.roles.permissions} ? '_reset'`);
  }
  for (const [i, p] of PIPELINE_DEFS.entries()) {
    await ex.insert(schema.pipelines).values({ code: p.code, name: p.name, sort: i, isActive: p.active ?? true }).onConflictDoNothing();
    await ex.update(schema.pipelines).set({ sort: i }).where(eq(schema.pipelines.code, p.code));
    const pid = (await ex.query.pipelines.findFirst({ where: eq(schema.pipelines.code, p.code) }))!.id;
    for (const [j, s] of p.stages.entries()) {
      await ex.insert(schema.stages).values({ pipelineId: pid, code: s.code, name: s.name, sort: j * 10, kind: s.kind ?? "open", color: s.color ?? null, isActive: s.active ?? true }).onConflictDoNothing();
    }
  }
  for (const t of TAG_DEFS) await ex.insert(schema.tags).values({ ...t, isSystem: true }).onConflictDoNothing();
  for (const d of DIRECTIONS) await ex.insert(schema.directions).values(d).onConflictDoNothing();
  const dirs = await ex.select().from(schema.directions);
  // Стартовий список виїздів - лише в порожню базу. Далі виїзди живуть з імпорту таблиці бронювань,
  // інакше кожне оновлення перезаписувало б їх старими даними за номером.
  const hasDepartures = (await ex.select({ id: schema.departures.id }).from(schema.departures).limit(1)).length > 0;
  for (const d of hasDepartures ? [] : DEPARTURES) {
    const code = directionCodeByName(d.direction);
    const directionId = dirs.find((x) => x.code === code)?.id ?? null;
    const values = {
      code: d.code, directionId, title: `${d.direction} ${d.start} - ${d.end}`, startDate: d.start, endDate: d.end,
      seatLimit: d.seats, priceEur: d.price, advanceEur: d.advance, fullPaymentDaysBefore: d.fullDays, status: d.status,
    };
    await ex.insert(schema.departures).values(values).onConflictDoUpdate({ target: schema.departures.code, set: { ...values } });
  }
  // Заїзди, яких немає в таблиці бронювань. Якщо виїзд цього напрямку на цю дату вже є (зокрема з таблиці) - не дублюємо
  for (const d of CRM_DEPARTURES) {
    const directionId = dirs.find((x) => x.code === d.direction)?.id;
    if (!directionId || await ex.query.departures.findFirst({ where: and(eq(schema.departures.directionId, directionId), eq(schema.departures.startDate, d.start)) })) continue;
    await ex.insert(schema.departures).values({
      code: d.code, directionId, title: d.title, startDate: d.start, endDate: d.end, seatLimit: d.seats, priceEur: d.price, advanceEur: d.advance, fullPaymentDaysBefore: 30, status: d.status,
    }).onConflictDoNothing();
  }
  await seedTaskTemplates(ex);
  clearRefCache();
  clearDirectionCache();
}
