/** Звірка пересланого в директ поста з каталогом оголошень (запис 44). Окремо від ads.ts, щоб ingest не імпортував worker-код. */
import { inArray, or, sql } from "drizzle-orm";
import { schema, type Executor } from "../db/client";
import type { Referral } from "./touchpoints";

/** Оголошення, що крутить пересланий пост (за ID медіа, ID поста Facebook або коротким кодом адреси) */
export async function adForShare(ex: Executor, meta: unknown): Promise<Referral | null> {
  const m = (meta ?? {}) as { share?: string; shareIds?: string[]; shortcodes?: string[] };
  if (!m.share) return null;
  const ids = (m.shareIds ?? []).filter(Boolean);
  const codes = (m.shortcodes ?? []).filter(Boolean);
  if (!ids.length && !codes.length) return null;
  const conds = [];
  if (ids.length) {
    conds.push(inArray(schema.adCatalog.igMediaId, ids));
    conds.push(sql`split_part(${schema.adCatalog.objectStoryId}, '_', 2) in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`);
  }
  if (codes.length) conds.push(inArray(schema.adCatalog.shortcode, codes));
  const rows = await ex.select().from(schema.adCatalog).where(or(...conds)).orderBy(sql`${schema.adCatalog.status} = 'active' desc`, sql`${schema.adCatalog.syncedAt} desc nulls last`).limit(1);
  const a = rows[0];
  if (!a) return null;
  return {
    adId: a.adId, adName: a.adName, adTitle: a.adName, campaignId: a.campaignId, campaignName: a.campaignName,
    adsetId: a.adsetId, adsetName: a.adsetName, source: "ADS", ref: "shared_post",
    raw: { via: "shared_post", preview: { photoUrl: a.thumbnailUrl, sourceUrl: a.permalink } },
  };
}

