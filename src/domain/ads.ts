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
import { loadDirections, parseAdNames } from "./touchpoints";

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
    zernioId: s(a._id ?? a.id), currency: s(a.currency ?? a.metrics?.currency ?? a.adAccountCurrency ?? a.platformAdAccountCurrency),
    zernioAccountId: s(a.accountId),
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
      // Аудиторія, напрямок і гео з назв (за шаблоном «RT|COLD|LAL | Напрямок | ГЕО»); вручну задане не перезаписуємо
      const cur = await db.query.adCatalog.findFirst({ where: eq(schema.adCatalog.adId, adId) });
      if (cur && (!cur.audience || !cur.directionId || !cur.geo)) {
        const p = parseAdNames([row.adsetName, row.campaignName, row.adName], await loadDirections(db));
        await db.update(schema.adCatalog).set({
          audience: cur.audience ?? p.audience ?? null, directionId: cur.directionId ?? p.directionId, geo: cur.geo ?? p.geo,
        }).where(eq(schema.adCatalog.adId, adId));
      }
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

/**
 * Витрати по днях (запис 77): невеликими порціями. Спершу ті, що ще не завантажувались,
 * далі активні оголошення - раз на 3 години, решта - раз на тиждень (дані за минуле в кабінеті можуть уточнюватися).
 */
export async function runAdSpendSync(limit = 15) {
  if (!(await getSecret("ZERNIO_API_KEY"))) return 0;
  const rows = await db.select().from(schema.adCatalog).where(sql`${schema.adCatalog.dailySyncedAt} is null
      or (${schema.adCatalog.status} = 'active' and ${schema.adCatalog.dailySyncedAt} < now() - interval '3 hours')
      or ${schema.adCatalog.dailySyncedAt} < now() - interval '7 days'`)
    .orderBy(sql`${schema.adCatalog.dailySyncedAt} asc nulls first`).limit(limit);
  let n = 0;
  for (const ad of rows) {
    try {
      const daily = (ad.zernioId ? await remote.zernioAdDaily(ad.zernioId) : null) ?? await remote.zernioAdDaily(ad.adId);
      await db.transaction(async (tx) => {
        for (const d of daily ?? []) {
          const v = { spend: d.spend.toFixed(2), impressions: d.impressions, clicks: d.clicks, reach: d.reach, conversations: d.conversations ?? 0, updatedAt: new Date() };
          await tx.insert(schema.adSpendDaily).values({ adId: ad.adId, day: d.date, ...v }).onConflictDoUpdate({ target: [schema.adSpendDaily.adId, schema.adSpendDaily.day], set: v });
        }
        await tx.update(schema.adCatalog).set({ dailySyncedAt: new Date() }).where(eq(schema.adCatalog.adId, ad.adId));
      });
      n++;
    } catch (e) {
      console.error("Витрати оголошення", ad.adId, (e as Error).message);
      // Не блокуємо чергу: активне - повтор через 3 години, решта - через тиждень
      await db.update(schema.adCatalog).set({ dailySyncedAt: new Date() }).where(eq(schema.adCatalog.adId, ad.adId));
    }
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
