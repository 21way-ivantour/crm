/**
 * Журнал вхідних подій: усе, що прийшло у вебхук, спершу зберігається як є (inbound_events),
 * потім обробляється. Помилка обробки не губить подію - її повторить фоновий обробник (до 8 спроб).
 */
import { and, asc, eq, lt, sql } from "drizzle-orm";
import { db, schema } from "../db/client";
import { parsePayload } from "../connectors";
import type { Provider } from "../connectors/types";
import { applyEvent } from "./ingest";

export const MAX_ATTEMPTS = 8;

export async function storeEvent(provider: Provider, externalEventId: string, eventType: string, payload: unknown) {
  const rows = await db.insert(schema.inboundEvents).values({ provider, externalEventId, eventType, payload: payload as object })
    .onConflictDoNothing().returning({ id: schema.inboundEvents.id });
  return rows[0]?.id ?? null; // null - подія вже була
}

export async function processEvent(id: number) {
  return db.transaction(async (tx) => {
    const rows = await tx.execute(sql`select * from inbound_events where id = ${id} and status in ('pending','error') for update skip locked`);
    const row = rows[0] as { provider: Provider; payload: unknown; attempts: number } | undefined;
    if (!row) return "skipped";
    try {
      const parsed = parsePayload(row.provider, row.payload);
      let any = false;
      await tx.transaction(async (inner) => {
        for (const ev of parsed.events) {
          const r = await applyEvent(inner, ev);
          if (r.status === "done") any = true;
        }
      });
      await tx.update(schema.inboundEvents).set({ status: any ? "done" : "ignored", processedAt: new Date(), attempts: row.attempts + 1, error: null })
        .where(eq(schema.inboundEvents.id, id));
      return any ? "done" : "ignored";
    } catch (e) {
      await tx.update(schema.inboundEvents).set({ status: "error", attempts: row.attempts + 1, error: String((e as Error)?.stack ?? e).slice(0, 2000) })
        .where(eq(schema.inboundEvents.id, id));
      return "error";
    }
  });
}

/** Обробити події, що чекають, або повторити ті, що впали (з паузою, яка росте) */
export async function processPending(limit = 50) {
  const rows = await db.select({ id: schema.inboundEvents.id, status: schema.inboundEvents.status, attempts: schema.inboundEvents.attempts, receivedAt: schema.inboundEvents.receivedAt })
    .from(schema.inboundEvents)
    .where(sql`(${schema.inboundEvents.status} = 'pending') or (${schema.inboundEvents.status} = 'error' and ${schema.inboundEvents.attempts} < ${MAX_ATTEMPTS})`)
    .orderBy(asc(schema.inboundEvents.id)).limit(limit);
  let n = 0;
  for (const r of rows) {
    if (r.status === "error") {
      const waitMs = Math.min(2 ** r.attempts * 10_000, 3600_000);
      if (Date.now() - r.receivedAt.getTime() < waitMs) continue;
    }
    await processEvent(r.id);
    n++;
  }
  return n;
}

export async function retryEvent(id: number) {
  await db.update(schema.inboundEvents).set({ status: "pending", attempts: 0 }).where(and(eq(schema.inboundEvents.id, id), lt(schema.inboundEvents.attempts, 1000)));
  return processEvent(id);
}
