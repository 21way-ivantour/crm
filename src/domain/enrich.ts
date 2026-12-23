/**
 * Дозаповнення профілю з Zernio (імʼя, @нік, аватарка) через картку розмови.
 * - Розмови, що прийшли без клієнта (до виправлення розбору), отримують клієнта і угоду.
 * - Аватарки Instagram мають термін дії посилання, тому оновлюються раз на 3 дні.
 */
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { db, schema } from "../db/client";
import { zernioConversationProfile } from "../connectors/send";
import { dealForOutbound, refreshClientProfile, resolveIdentity } from "./ingest";

const REFRESH_MS = 3 * 86400_000;

export async function enrichZernioProfiles(limit = 10) {
  // 1) Розмови без клієнта
  const orphans = await db.select({ c: schema.conversations, a: schema.channelAccounts }).from(schema.conversations)
    .innerJoin(schema.channelAccounts, eq(schema.channelAccounts.id, schema.conversations.channelAccountId))
    .where(and(eq(schema.channelAccounts.provider, "zernio"), eq(schema.conversations.kind, "direct"), isNull(schema.conversations.clientId),
      sql`${schema.conversations.externalId} not like 'comments:%'`))
    .limit(200);
  const due = orphans.filter(({ c }) => (tried.get(c.id) ?? 0) < Date.now() - 30 * 60_000).slice(0, limit);
  let n = 0;
  for (const { c, a } of due) {
    try {
      const p = await zernioConversationProfile(c.externalId, a.externalId);
      if (!p?.id) { await touchConv(c.id); continue; }
      await db.transaction(async (tx) => {
        const at = c.lastMessageAt ?? new Date();
        const r = await resolveIdentity(tx, a, {
          externalUserId: p.id!, username: p.username ?? (p.name?.startsWith("@") ? p.name.slice(1) : null),
          displayName: p.name && !p.name.startsWith("@") ? p.name : null, avatarUrl: p.picture,
          phone: a.platform === "whatsapp" ? p.id : null,
        }, at);
        await tx.update(schema.conversations).set({ identityId: r.identity.id, clientId: r.clientId }).where(eq(schema.conversations.id, c.id));
        await tx.update(schema.messages).set({ clientId: r.clientId }).where(and(eq(schema.messages.conversationId, c.id), isNull(schema.messages.clientId)));
        await tx.update(schema.channelIdentities).set({ profileFetchedAt: new Date() }).where(eq(schema.channelIdentities.id, r.identity.id));
        const [last] = await tx.select({ text: schema.messages.text }).from(schema.messages)
          .where(and(eq(schema.messages.conversationId, c.id), eq(schema.messages.direction, "out"))).orderBy(desc(schema.messages.sentAt)).limit(1);
        await dealForOutbound(tx, r.clientId, a.id, at, null, last?.text ?? null);
      });
      n++;
    } catch (e) {
      console.error("Zernio: не вдалося дозаповнити розмову", c.id, (e as Error).message);
      await touchConv(c.id);
    }
  }
  // 2) Особи без аватарки/імені або з застарілою аватаркою
  const stale = await db.select({ i: schema.channelIdentities, a: schema.channelAccounts, convExt: schema.conversations.externalId })
    .from(schema.channelIdentities)
    .innerJoin(schema.channelAccounts, eq(schema.channelAccounts.id, schema.channelIdentities.channelAccountId))
    .innerJoin(schema.conversations, and(eq(schema.conversations.identityId, schema.channelIdentities.id), sql`${schema.conversations.externalId} not like 'comments:%'`))
    .where(and(eq(schema.channelAccounts.provider, "zernio"),
      sql`(${schema.channelIdentities.profileFetchedAt} is null or ${schema.channelIdentities.profileFetchedAt} < ${new Date(Date.now() - REFRESH_MS).toISOString()}::timestamptz)`))
    .limit(limit);
  for (const { i, a, convExt } of stale) {
    try {
      const p = await zernioConversationProfile(convExt, a.externalId);
      const username = p?.username ?? (p?.name?.startsWith("@") ? p.name.slice(1) : null);
      const name = p?.name && !p.name.startsWith("@") ? p.name : null;
      await db.update(schema.channelIdentities).set({
        profileFetchedAt: new Date(), avatarUrl: p?.picture ?? i.avatarUrl, username: username?.toLowerCase() ?? i.username, displayName: name ?? i.displayName,
      }).where(eq(schema.channelIdentities.id, i.id));
      if (p) await refreshClientProfile(db, i.clientId, { displayName: name, username: username?.toLowerCase() ?? i.username, avatarUrl: p.picture });
      n++;
    } catch (e) {
      console.error("Zernio: не вдалося оновити профіль", i.id, (e as Error).message);
      await db.update(schema.channelIdentities).set({ profileFetchedAt: new Date() }).where(eq(schema.channelIdentities.id, i.id));
    }
  }
  return n;
}

/** Невдалі спроби по розмовах без клієнта - не частіше разу на 30 хвилин */
const tried = new Map<string, number>();
async function touchConv(id: string) { tried.set(id, Date.now()); }
