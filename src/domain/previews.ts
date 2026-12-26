/**
 * Превʼю як в Instagram (записи 118, 119): пересланий пост або рілс, відповідь на історію, пост під коментарем, креатив реклами.
 * Посилання Instagram на картинки протухають (історії - за добу), тому CRM зберігає маленьку копію: до 480 пікселів
 * по ширині, WebP ~60%, у середньому 30-60 КБ. Копія робиться у фоні одразу після повідомлення і віддається окремим
 * запитом після показу сторінки - відкриття переписки не гальмує.
 *
 * Ключі: att:<id вкладення>, msg:<id повідомлення> (пост коментаря), tp:<id дотику> (креатив реклами), ad:<id оголошення>.
 */
import { and, eq, gte, sql } from "drizzle-orm";
import { db, schema, type Executor } from "../db/client";
import { fileResponse } from "../lib/files";
import { storage } from "../lib/storage";
import { attachmentStream } from "./media";

const MAX_SOURCE = 25 * 1024 * 1024;
const WIDTH = 480;

export const PREVIEW_KEY = /^(att|msg|tp|ad):[\w.-]{1,80}$/;

type Shrunk = { data: Buffer; mime: string };

/** Стиснути картинку: sharp, якщо є на сервері; інакше лишити оригінал, якщо він невеликий */
export async function shrink(buf: Buffer, mime: string | null): Promise<Shrunk | null> {
  try {
    const sharp = (await import("sharp")).default;
    const data = await sharp(buf, { failOn: "none" }).rotate().resize({ width: WIDTH, withoutEnlargement: true }).webp({ quality: 60 }).toBuffer();
    return { data, mime: "image/webp" };
  } catch {
    if (mime?.startsWith("image/") && buf.length <= 400 * 1024) return { data: buf, mime };
    return null;
  }
}

async function fetchUrl(url: string | null | undefined): Promise<{ buf: Buffer; mime: string | null } | null> {
  if (!url || !/^https:\/\//.test(url)) return null;
  const r = await fetch(url, { signal: AbortSignal.timeout(15_000) }).catch(() => null);
  return r ? bodyOf(r) : null;
}

async function bodyOf(r: Response) {
  if (!r.ok) return null;
  const mime = r.headers.get("content-type");
  if (mime && !mime.startsWith("image/")) return null;
  const buf = Buffer.from(await r.arrayBuffer());
  return buf.length && buf.length <= MAX_SOURCE ? { buf, mime } : null;
}

/** Джерело картинки за ключем */
async function source(ex: Executor, key: string): Promise<{ buf: Buffer; mime: string | null } | null> {
  const [kind, id] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
  if (kind === "att") {
    const a = await ex.query.attachments.findFirst({ where: eq(schema.attachments.id, id) });
    if (!a || (a.kind !== "image" && a.kind !== "sticker")) return null;
    return bodyOf(await attachmentStream(a));
  }
  if (kind === "ad") {
    const ad = await ex.query.adCatalog.findFirst({ where: eq(schema.adCatalog.adId, id) });
    return fetchUrl(ad?.thumbnailUrl);
  }
  if (kind === "tp") {
    const tp = await ex.query.touchpoints.findFirst({ where: eq(schema.touchpoints.id, id) });
    const p = ((tp?.raw as Record<string, unknown> | null)?.preview ?? null) as { photoUrl?: string } | null;
    const got = await fetchUrl(p?.photoUrl);
    if (got || !tp?.adId) return got;
    return source(ex, `ad:${tp.adId}`);
  }
  if (kind === "msg") {
    const m = await ex.query.messages.findFirst({ where: eq(schema.messages.id, id) });
    const meta = (m?.meta ?? {}) as Record<string, string | null>;
    const got = await fetchUrl(meta.imageUrl);
    if (got) return got;
    // Пост коментаря з каталогу оголошень: те саме оголошення або той самий пост Instagram
    const ad = meta.adId || meta.platformPostId
      ? (await ex.execute(sql`select thumbnail_url from ad_catalog where ad_id = ${meta.adId ?? ""} or ig_media_id = ${meta.platformPostId ?? ""}
          or object_story_id like ${"%_" + (meta.platformPostId ?? "-")} limit 1`) as unknown as { thumbnail_url: string | null }[])[0]
      : undefined;
    if (ad?.thumbnail_url) return fetchUrl(ad.thumbnail_url);
    const att = m ? await ex.query.attachments.findFirst({ where: eq(schema.attachments.messageId, m.id) }) : undefined;
    return att ? source(ex, `att:${att.id}`) : null;
  }
  return null;
}

/**
 * Пост реклами, з якого людина написала (запис 152): самої картинки Instagram не віддає, але креатив є в довіднику оголошень.
 * Шукаємо за ID поста, далі за рекламним дотиком цієї людини в ту саму хвилину.
 */
async function adPostImage(ex: Executor, attachmentId: string): Promise<{ buf: Buffer; mime: string | null } | null> {
  const [r] = await ex.execute(sql`select coalesce(
      (select c.ad_id from ad_catalog c where c.thumbnail_url is not null and c.ig_media_id in (select jsonb_array_elements_text(case when jsonb_typeof(m.meta->'shareIds') = 'array' then m.meta->'shareIds' else '[]'::jsonb end)) limit 1),
      (select c.ad_id from touchpoints tp join ad_catalog c on c.ad_id = tp.ad_id where tp.client_id = m.client_id and c.thumbnail_url is not null
        and tp.occurred_at between m.sent_at - interval '5 minutes' and m.sent_at + interval '5 minutes' order by abs(extract(epoch from tp.occurred_at - m.sent_at)) limit 1)) as ad_id
    from attachments a join messages m on m.id = a.message_id
    where a.id = ${attachmentId} and m.direction = 'in' and m.meta->>'share' is not null`) as unknown as { ad_id: string | null }[];
  const p = r?.ad_id ? await ensurePreview(ex, `ad:${r.ad_id}`) : null;
  return p?.status === "ok" && p.storageKey ? { buf: await storage().get(p.storageKey), mime: p.mime } : null;
}

/** Зробити і зберегти маленьку копію (якщо ще немає). Невдачу запамʼятовуємо, щоб не смикати джерело щоразу */
export async function ensurePreview(ex: Executor, key: string): Promise<typeof schema.mediaPreviews.$inferSelect> {
  const cur = await ex.query.mediaPreviews.findFirst({ where: eq(schema.mediaPreviews.key, key) });
  if (cur?.status === "ok") return cur;
  const recent = cur?.status === "failed" && Date.now() - +cur.createdAt < 6 * 3600_000;
  let src = recent ? null : await source(ex, key).catch(() => null);
  if (!src && key.startsWith("att:")) src = await adPostImage(ex, key.slice(4)).catch(() => null);
  if (!src && recent) return cur!;
  const small = src ? await shrink(src.buf, src.mime) : null;
  const row = small
    ? { key, storageKey: await storage().put(small.data, { ext: small.mime.split("/")[1] }), mime: small.mime, sizeBytes: small.data.length, status: "ok", createdAt: new Date() }
    : { key, storageKey: null, mime: null, sizeBytes: null, status: "failed", createdAt: new Date() };
  const [saved] = await ex.insert(schema.mediaPreviews).values(row).onConflictDoUpdate({ target: schema.mediaPreviews.key, set: row }).returning();
  return saved!;
}

export async function previewResponse(key: string): Promise<Response> {
  const p = await ensurePreview(db, key);
  if (p?.status !== "ok" || !p.storageKey) return new Response(null, { status: 404, headers: { "Cache-Control": "private, max-age=600" } });
  const data = await storage().get(p.storageKey);
  return fileResponse(data, p.mime ?? "image/webp", { cache: "private, max-age=86400, immutable" });
}

/**
 * Фон: копії для свіжих історій, пересланих постів і коментарів (історії зникають за добу - тому одразу, а не при відкритті).
 * Порціями, щоб не навантажувати сервер.
 */
export async function runPreviewCache(limit = 20) {
  const since = new Date(Date.now() - 2 * 86400_000);
  const atts = await db.select({ id: schema.attachments.id }).from(schema.attachments)
    .innerJoin(schema.messages, eq(schema.messages.id, schema.attachments.messageId))
    .where(and(gte(schema.messages.sentAt, since), sql`${schema.attachments.kind} in ('image', 'sticker')`,
      sql`(${schema.messages.meta}->>'story' is not null or ${schema.messages.meta}->>'share' is not null)`,
      sql`not exists (select 1 from media_previews p where p.key = 'att:' || ${schema.attachments.id}::text)`))
    .limit(limit);
  const comments = await db.select({ id: schema.messages.id }).from(schema.messages)
    .where(and(gte(schema.messages.sentAt, since), sql`${schema.messages.meta}->>'type' = 'comment'`,
      sql`not exists (select 1 from media_previews p where p.key = 'msg:' || ${schema.messages.id}::text)`))
    .limit(limit);
  let n = 0;
  for (const k of [...atts.map((a) => `att:${a.id}`), ...comments.map((m) => `msg:${m.id}`)]) {
    await ensurePreview(db, k).catch((e) => console.error("preview", k, (e as Error).message));
    n++;
  }
  return n;
}

/** Скільки місця займають копії (для сторінки «Інтеграції») */
export async function previewStats() {
  const [r] = await db.execute(sql`select count(*) filter (where status = 'ok')::int as n, coalesce(sum(size_bytes), 0)::bigint as bytes from media_previews`) as unknown as { n: number; bytes: string }[];
  return { count: r?.n ?? 0, bytes: Number(r?.bytes ?? 0) };
}
