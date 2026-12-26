/**
 * Приховані копії оголошень (запис 151). Meta крутить один креатив у кількох варіантах і в переписку передає id та назву варіанта:
 * «Грузія_відео_хінкалі_Group_1». У кабінеті такого оголошення немає - витрати йдуть по основному, тому в аналітиці виходив
 * рядок із заявками без витрат, кампанії й групи. Тут варіант зводиться до основного оголошення.
 * Початковий id лишається в raw.groupAdId дотику.
 */
import { eq, sql } from "drizzle-orm";
import { db, schema, type Executor } from "../db/client";
import { remote } from "../connectors/remote";
import { loadState, saveState } from "./syncState";
import type { Referral } from "./touchpoints";

const GROUP = /[_\s]*Group[_\s]*\d+\s*$/i;
export const isGroupAd = (title: string | null | undefined) => !!title && GROUP.test(title);
export const baseAdName = (title: string) => title.replace(GROUP, "").trim();

const KEY = "ad_twins";
/** main: варіант → основне оголошення; tried: коли востаннє питали кабінет про невідоме оголошення */
type State = { main?: Record<string, string>; tried?: Record<string, number> };
const RETRY_MS = 24 * 3600_000;

const big = (v: string) => (/^\d+$/.test(v) ? BigInt(v) : 0n);

/** Основне оголошення для варіанта: та сама назва; якщо таких кілька - та сама група, далі ті, що витрачали того дня, далі найближчий молодший id */
export async function pickMainAd(ex: Executor, o: { adId: string; name: string; adsetId?: string | null; at?: Date | null }) {
  const rows = await ex.execute(sql`select c.ad_id, c.adset_id, exists (select 1 from ad_spend_daily s where s.ad_id = c.ad_id and s.spend > 0
        and s.day between ${(o.at ?? new Date()).toISOString().slice(0, 10)}::date - 3 and ${(o.at ?? new Date()).toISOString().slice(0, 10)}::date + 1) as live
    from ad_catalog c where c.ad_id <> ${o.adId} and lower(trim(c.ad_name)) = lower(${baseAdName(o.name)})`) as unknown as { ad_id: string; adset_id: string | null; live: boolean }[];
  const gid = big(o.adId);
  const far = (id: string) => { const d = gid - big(id); return d >= 0n ? d : -d * 1000n; };
  return rows.sort((a, b) => Number(!!o.adsetId && b.adset_id === o.adsetId) - Number(!!o.adsetId && a.adset_id === o.adsetId)
    || Number(b.live) - Number(a.live) || (far(a.ad_id) < far(b.ad_id) ? -1 : 1))[0]?.ad_id ?? null;
}

/** Рекламне джерело з основним оголошенням замість варіанта; звичайне оголошення повертається як є */
export async function mainAd(ex: Executor, r: Referral, at?: Date | null): Promise<Referral> {
  if (!r.adId) return r;
  const title = r.adTitle ?? r.adName ?? null;
  const known = (await loadState<State>(ex, KEY)).main?.[r.adId];
  if (!known && !isGroupAd(title)) return r;
  const id = known ?? await pickMainAd(ex, { adId: r.adId, name: title!, adsetId: r.adsetId, at });
  const clean = (v: string | null | undefined) => (v ? baseAdName(v) : v);
  return {
    ...r, adId: id ?? r.adId, adTitle: clean(r.adTitle), adName: clean(r.adName),
    raw: { ...((r.raw as object | null) ?? {}), groupAdId: r.adId },
  };
}

/**
 * Прохід після оновлення кабінету: оголошення з переписок, яких немає в довіднику, питаємо в Meta наживо (кампанія, група),
 * варіанти зводимо до основних. saveRow - запис оголошення в довідник (ads.ts).
 */
export async function resolveAdTwins(saveRow: (ad: any) => Promise<string | null>, limit = 20): Promise<number> {
  const st = await loadState<State>(db, KEY);
  const main = st.main ?? {}, tried = st.tried ?? {};
  const rows = await db.execute(sql`select x.id, max(x.title) as title, min(x.at) as at, max(ca.external_id) as account from (
      select coalesce(tp.raw->>'groupAdId', tp.ad_id) as id, tp.ad_title as title, tp.occurred_at as at, tp.channel_account_id, tp.ad_id, tp.raw from touchpoints tp
      where tp.ad_id is not null and (tp.ad_title ~* 'Group[_ ]*[0-9]+ *$' or tp.raw ? 'groupAdId' or not exists (select 1 from ad_catalog c where c.ad_id = tp.ad_id))) x
    left join channel_accounts ca on ca.id = x.channel_account_id and ca.provider = 'zernio'
    group by x.id order by min(x.at) desc`) as unknown as { id: string; title: string | null; at: string; account: string | null }[];
  const accounts = (await db.execute(sql`select zernio_account_id as id from ad_catalog where zernio_account_id is not null group by 1 order by count(*) desc limit 4`) as unknown as { id: string }[]).map((a) => a.id);
  let asked = 0, fixed = 0;
  for (const r of rows) {
    if (!main[r.id] && /^\d+$/.test(r.id) && asked < limit && Date.now() - (tried[r.id] ?? 0) > RETRY_MS) {
      asked++;
      tried[r.id] = Date.now();
      let live: any = null;
      try {
        for (const a of [...new Set([...accounts, ...(r.account ? [r.account] : [])])]) { live = await remote.zernioAdLive(r.id, a); if (live) break; }
      } catch (e) { console.error("Оголошення з переписки:", r.id, (e as Error).message); delete tried[r.id]; break; }
      const name: string | null = live?.name ?? r.title;
      const adsetId = live?.platformAdSetId ? String(live.platformAdSetId) : null;
      const parent = name && (isGroupAd(name) || isGroupAd(r.title)) ? await pickMainAd(db, { adId: r.id, name: isGroupAd(name) ? name : r.title!, adsetId, at: new Date(r.at) }) : null;
      if (parent) main[r.id] = parent;
      // Основного в довіднику немає - хоча б кампанія і група з кабінету
      else if (live) await saveRow({ ...live, platformAdId: live.platformAdId ?? r.id, name: name ? baseAdName(name) : null });
    }
    // Кабінет не відповів, а назва однозначна - зводимо за назвою, без запису в довідник пар
    const target = main[r.id] ?? (isGroupAd(r.title) ? await pickMainAd(db, { adId: r.id, name: r.title!, at: new Date(r.at) }) : null);
    if (target) fixed += await moveTouches(r.id, target);
  }
  await saveState(db, KEY, { main, tried });
  return fixed;
}

async function moveTouches(from: string, to: string) {
  const c = await db.query.adCatalog.findFirst({ where: eq(schema.adCatalog.adId, to) });
  if (!c) return 0;
  const r = await db.execute(sql`update touchpoints set ad_id = ${to}, ad_title = ${c.adName}, campaign_id = ${c.campaignId}, campaign_name = ${c.campaignName},
      adset_id = ${c.adsetId}, adset_name = ${c.adsetName}, direction_id = coalesce(${c.directionId}::uuid, direction_id),
      raw = coalesce(raw, '{}'::jsonb) || jsonb_build_object('groupAdId', ${from}::text)
    where ad_id <> ${to} and (ad_id = ${from} or raw->>'groupAdId' = ${from}) returning id`) as unknown as { id: string }[];
  return r.length;
}
