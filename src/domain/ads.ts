/**
 * Каталог оголошень з рекламного кабінету (через Zernio) - записи 44 і 56.
 * Навіщо: клієнт часто пересилає рекламний пост собі в директ і пише вже звідти. Meta в такому разі не передає,
 * що людина з реклами, а UTM у директ не приходять ніколи. Звіряємо пересланий пост з постами оголошень.
 */
import { and, eq, gte, sql } from "drizzle-orm";
import { db, schema } from "../db/client";
import { remote } from "../connectors/remote";
import { getSecret } from "../lib/settings";
import { applyAdToDeal } from "./ingest";
import { findOpenDeal } from "./deals";
import { adForShare } from "./adMatch";

const s = (v: unknown) => (v == null || v === "" ? null : String(v));
const day = (d: Date) => d.toISOString().slice(0, 10);

export function shortcodeOf(url: string | null) {
  const m = url?.match(/instagram\.com\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]{5,})/);
  return m ? m[1]! : null;
}

export function catalogRow(a: any) {
  const c = a?.creative ?? {};
  const adId = s(a?.platformAdId ?? a?.adId);
  if (!adId) return null;
  const permalink = s(c.instagramPermalinkUrl);
  return {
    adId, adName: s(a.name), adsetId: s(a.platformAdSetId), adsetName: s(a.adSetName),
    campaignId: s(a.platformCampaignId), campaignName: s(a.campaignName),
    platform: s(a.platform), status: s(a.status), adAccountId: s(a.platformAdAccountId), adAccountName: s(a.platformAdAccountName),
    igMediaId: s(c.effectiveInstagramMediaId), objectStoryId: s(c.effectiveObjectStoryId ?? c.objectStoryId),
    permalink, shortcode: shortcodeOf(permalink), thumbnailUrl: s(c.thumbnailUrl ?? c.imageUrl),
    metrics: a.metrics ?? null, syncedAt: new Date(),
  };
}

/** Оновити каталог: усі оголошення за 2 роки (ліміт Zernio - 730 днів) */
export async function syncAdCatalog() {
  if (!(await getSecret("ZERNIO_API_KEY"))) return 0;
  const end = new Date();
  const start = new Date(end.getTime() - 729 * 86400_000);
  let page = 1; let n = 0;
  for (;;) {
    const r = await remote.zernioAds(page, day(start), day(end));
    for (const a of r.items) {
      const row = catalogRow(a);
      if (!row) continue;
      const { adId, ...rest } = row;
      await db.insert(schema.adCatalog).values(row).onConflictDoUpdate({ target: schema.adCatalog.adId, set: { ...rest, updatedAt: new Date() } });
      n++;
    }
    if (!r.more || page >= 50) break;
    page++;
  }
  return n;
}

/**
 * Після оновлення каталогу: пересилання рекламних постів за останні 30 днів - угодам без реклами ставимо рекламу.
 * Так виправляються й угоди, створені до підключення кабінету (наприклад, «Грузія - Гудаурі»).
 */
export async function matchSharedPosts(days = 30) {
  const since = new Date(Date.now() - days * 86400_000);
  const rows = await db.select({ id: schema.messages.id, clientId: schema.messages.clientId, meta: schema.messages.meta, sentAt: schema.messages.sentAt, accountId: schema.conversations.channelAccountId })
    .from(schema.messages).innerJoin(schema.conversations, eq(schema.conversations.id, schema.messages.conversationId))
    .where(and(eq(schema.messages.direction, "in"), gte(schema.messages.sentAt, since), sql`${schema.messages.meta}->>'share' is not null`, sql`${schema.messages.clientId} is not null`));
  let n = 0;
  for (const r of rows) {
    await db.transaction(async (tx) => {
      const ref = await adForShare(tx, r.meta);
      if (!ref || !r.clientId) return;
      const open = await findOpenDeal(tx, r.clientId);
      if (!open) return;
      await applyAdToDeal(tx, open.id, r.clientId, r.accountId, ref, r.sentAt, 30 * 86400_000);
      n++;
    });
  }
  return n;
}

let lastSync = 0;
/** Для worker: каталог раз на 30 хвилин, потім звірка пересланих постів */
export async function runAdSync(force = false) {
  if (!force && Date.now() - lastSync < 30 * 60_000) return 0;
  lastSync = Date.now();
  const n = await syncAdCatalog();
  if (n) await matchSharedPosts();
  return n;
}
