/** Присутність менеджерів: хто відкрив угоду і чи набирає відповідь (оновлюється кожні ~5 с, «живе» 20 с) */
import { and, eq, gt, ne } from "drizzle-orm";
import { schema, type Executor } from "../db/client";

const TTL_MS = 20_000;

export async function setPresence(ex: Executor, userId: string, dealId: string | null, clientId: string | null, typing: boolean) {
  const at = new Date();
  await ex.insert(schema.presence).values({ userId, dealId, clientId, typing, at })
    .onConflictDoUpdate({ target: schema.presence.userId, set: { dealId, clientId, typing, at } });
}

export async function viewersOf(ex: Executor, dealId: string, exceptUserId: string) {
  return ex.select({ userId: schema.presence.userId, name: schema.users.fullName, typing: schema.presence.typing })
    .from(schema.presence).innerJoin(schema.users, eq(schema.users.id, schema.presence.userId))
    .where(and(eq(schema.presence.dealId, dealId), ne(schema.presence.userId, exceptUserId), gt(schema.presence.at, new Date(Date.now() - TTL_MS))));
}
