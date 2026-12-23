/** Стан фонових процесів, які виконуються частинами: де зупинились, чи завершили, остання помилка */
import { eq, sql } from "drizzle-orm";
import { schema, type Executor } from "../db/client";

export async function loadState<T extends object>(ex: Executor, key: string): Promise<Partial<T>> {
  const r = await ex.query.syncState.findFirst({ where: eq(schema.syncState.key, key) });
  return (r?.data ?? {}) as Partial<T>;
}

export async function saveState(ex: Executor, key: string, data: object) {
  await ex.insert(schema.syncState).values({ key, data }).onConflictDoUpdate({ target: schema.syncState.key, set: { data, updatedAt: sql`now()` } });
}
