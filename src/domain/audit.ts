import { schema, type Executor } from "../db/client";

export type Actor = { userId: string | null; ip?: string | null };
export const SYSTEM: Actor = { userId: null };

export async function audit(ex: Executor, actor: Actor, action: string, entity?: string, entityId?: string, details?: unknown) {
  await ex.insert(schema.auditLog).values({
    userId: actor.userId, action, entity, entityId, ip: actor.ip ?? null, details: details ?? null,
  });
}

export async function recordFieldChanges(
  ex: Executor, actor: Actor, entity: string, entityId: string,
  before: Record<string, unknown>, after: Record<string, unknown>,
) {
  const rows = Object.keys(after)
    .filter((k) => JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null))
    .map((field) => ({ entity, entityId, field, oldValue: before[field] ?? null, newValue: after[field] ?? null, userId: actor.userId }));
  if (rows.length) await ex.insert(schema.fieldHistory).values(rows);
  return rows.length;
}
