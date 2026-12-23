/**
 * Гайди (записи 108, 113, 127): PDF лежить у CRM, CRM дає постійне посилання /g/<адреса>.
 * Спрощена схема (запис 127, без «Зовнішнього запиту» ManyChat): CRM сама бачить у переписці
 * - кодове слово гайду від людини (Direct, відповідь на історію, коментар) → «запросив»;
 * - наше повідомлення з посиланням на гайд або наша відповідь одразу після кодового слова (ManyChat, менеджер) → «надіслано»;
 * і ставить мітку «Гайд: …» та напрямок угоди. Відкриття посилання записується (з ?u=<нік>, якщо є).
 * Зовнішній запит ManyChat (handleGuideRequest) лишається як запасний шлях для тарифу Pro.
 */
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { schema, type Executor } from "../db/client";
import { AppError, notFound } from "../lib/errors";
import { normalizeUsername } from "../lib/contacts";
import { SYSTEM, type Actor } from "./audit";
import { createDeal, findOpenDeal, hasEarlierDeals } from "./deals";
import { ensureAccount, resolveIdentity } from "./ingest";
import { recordTouchpoint } from "./touchpoints";

const TR: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "h", ґ: "g", д: "d", е: "e", є: "ie", ж: "zh", з: "z", и: "y", і: "i", ї: "i", й: "i", к: "k", л: "l", м: "m",
  н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "kh", ц: "ts", ч: "ch", ш: "sh", щ: "shch", ь: "", ю: "iu", я: "ia", "'": "", "’": "",
  ё: "e", ы: "y", э: "e", ъ: "",
};
/** Адреса гайду латиницею: «Ісландія» → islandiia */
export function guideSlug(country: string) {
  const s = country.trim().toLowerCase().split("").map((c) => TR[c] ?? c).join("").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return s.slice(0, 60) || "guide";
}

const tagCode = (slug: string) => `guide_${slug.replace(/-/g, "_")}`;

/** Кодове слово для порівняння: малі літери, без емодзі й розділових знаків, апострофи однакові */
export function normalizeKeyword(s: string | null | undefined) {
  return (s ?? "").toLowerCase().replace(/[’ʼ`']/g, "'").replace(/[^\p{L}\p{N}' ]+/gu, " ").replace(/\s+/g, " ").trim();
}
/** «Грузія, georgia ,  ГРУЗІЯ» → ["грузія", "georgia"] */
export function parseKeywords(raw: string | string[] | null | undefined) {
  const list = Array.isArray(raw) ? raw : (raw ?? "").split(/[,;\n]/);
  return [...new Set(list.map(normalizeKeyword).filter(Boolean))].slice(0, 20);
}

async function checkKeywords(ex: Executor, keywords: string[], selfId: string | null) {
  if (!keywords.length) return;
  const rows = await ex.execute(sql`select country, title, k from guides, unnest(keywords) k
    where deleted_at is null and k in (${sql.join(keywords.map((k) => sql`${k}`), sql`, `)})
    ${selfId ? sql`and id <> ${selfId}` : sql``} limit 1`) as unknown as { country: string; title: string | null; k: string }[];
  if (rows[0]) throw new AppError("conflict", `Кодове слово «${rows[0].k}» вже є в гайді «${rows[0].title || rows[0].country}»`);
}

const guideLabel = (country: string, title?: string | null) => (title?.trim() ? `${country.trim()} · ${title.trim()}` : country.trim());

async function ensureTag(ex: Executor, slug: string, label: string) {
  const code = tagCode(slug);
  const name = `Гайд: ${label}`;
  const [t] = await ex.insert(schema.tags).values({ code, name, group: "Гайди", color: "#00625B" })
    .onConflictDoUpdate({ target: schema.tags.code, set: { name } }).returning();
  return t!;
}

async function freeSlug(ex: Executor, candidates: string[]) {
  for (const c of candidates) {
    const slug = guideSlug(c);
    const taken = await ex.query.guides.findFirst({ where: eq(schema.guides.slug, slug) });
    if (!taken) return slug;
    if (taken.deletedAt) {
      await ex.update(schema.guides).set({ slug: `${taken.slug}-old-${Date.now().toString(36)}` }).where(eq(schema.guides.id, taken.id));
      return slug;
    }
  }
  return `${guideSlug(candidates[0]!)}-${Math.random().toString(36).slice(2, 6)}`;
}

export async function createGuide(ex: Executor, input: {
  country: string; slug?: string | null; title?: string | null; directionId?: string | null; channelAccountId?: string | null;
  keywords?: string | string[] | null;
  file?: { storageKey: string; mime: string; fileName: string; sizeBytes: number } | null;
}) {
  // Кілька гайдів на країну: адреса з країни, якщо зайнята - з країни і назви (запис 127)
  const slug = await freeSlug(ex, input.slug ? [input.slug] : [input.country, `${input.country} ${input.title ?? ""}`]);
  const keywords = input.keywords == null ? parseKeywords(input.country) : parseKeywords(input.keywords);
  await checkKeywords(ex, keywords, null);
  const tag = await ensureTag(ex, slug, guideLabel(input.country, input.title));
  const [g] = await ex.insert(schema.guides).values({
    country: input.country.trim(), slug, title: input.title ?? null, directionId: input.directionId ?? null, channelAccountId: input.channelAccountId ?? null,
    keywords, tagId: tag.id, ...(input.file ?? {}),
  }).returning();
  return g!;
}

export async function updateGuide(ex: Executor, id: string, patch: {
  country?: string; title?: string | null; directionId?: string | null; channelAccountId?: string | null; keywords?: string | string[] | null;
  file?: { storageKey: string; mime: string; fileName: string; sizeBytes: number } | null;
}) {
  const g = await ex.query.guides.findFirst({ where: and(eq(schema.guides.id, id), isNull(schema.guides.deletedAt)) });
  if (!g) throw notFound("Гайд");
  const set: Partial<typeof schema.guides.$inferInsert> = {};
  if (patch.country !== undefined || patch.title !== undefined) {
    const country = patch.country !== undefined ? patch.country.trim() : g.country;
    const title = patch.title !== undefined ? patch.title : g.title;
    set.country = country;
    set.tagId = (await ensureTag(ex, g.slug, guideLabel(country, title))).id;
  }
  if (patch.title !== undefined) set.title = patch.title;
  if (patch.keywords !== undefined) {
    set.keywords = parseKeywords(patch.keywords);
    await checkKeywords(ex, set.keywords, id);
  }
  if (patch.directionId !== undefined) set.directionId = patch.directionId;
  if (patch.channelAccountId !== undefined) set.channelAccountId = patch.channelAccountId;
  if (patch.file) Object.assign(set, patch.file);
  const [u] = await ex.update(schema.guides).set({ ...set, updatedAt: new Date() }).where(eq(schema.guides.id, id)).returning();
  return { guide: u!, oldKey: patch.file ? g.storageKey : null };
}

export async function deleteGuide(ex: Executor, id: string) {
  await ex.update(schema.guides).set({ deletedAt: new Date() }).where(eq(schema.guides.id, id));
}

export async function listGuides(ex: Executor) {
  return await ex.execute(sql`select g.id, g.country, g.slug, g.title, g.direction_id as "directionId", g.channel_account_id as "channelAccountId",
      g.file_name as "fileName", g.size_bytes as "sizeBytes", g.updated_at as "updatedAt", t.name as "tagName", coalesce(g.keywords, '{}') as keywords,
      (select count(distinct e.client_id)::int from guide_events e where e.guide_id = g.id and e.kind = 'requested') as requested,
      (select count(distinct coalesce(e.client_id::text, e.id::text))::int from guide_events e where e.guide_id = g.id and e.kind = 'sent') as sent,
      (select count(*)::int from guide_events e where e.guide_id = g.id and e.kind = 'opened') as opened,
      (select count(distinct e.client_id)::int from guide_events e where e.guide_id = g.id) as people
    from guides g left join tags t on t.id = g.tag_id where g.deleted_at is null order by g.country, g.title nulls first`) as unknown as {
      id: string; country: string; slug: string; title: string | null; directionId: string | null; channelAccountId: string | null;
      fileName: string | null; sizeBytes: number | null; updatedAt: string; tagName: string | null; keywords: string[];
      requested: number; sent: number; opened: number; people: number;
    }[];
}

export async function guideBySlug(ex: Executor, slug: string) {
  return ex.query.guides.findFirst({ where: and(eq(schema.guides.slug, slug), isNull(schema.guides.deletedAt)) });
}

/** Знайти гайд за адресою, країною або назвою мітки - ManyChat може передати будь-що з цього */
async function findGuide(ex: Executor, ref: string) {
  const r = ref.trim();
  const bySlug = await guideBySlug(ex, guideSlug(r));
  if (bySlug) return bySlug;
  const country = r.replace(/^гайд\s*:\s*/i, "").trim().toLowerCase();
  return (await ex.select().from(schema.guides).where(and(isNull(schema.guides.deletedAt), sql`lower(${schema.guides.country}) = ${country}`)).limit(1))[0] ?? null;
}

/**
 * ManyChat надіслав гайд: людина за ніком Instagram (тимчасова особа manychat:<id>, яка склеїться з перепискою, коли прийде
 * перше повідомлення з Zernio), мітка «Гайд: <країна>», угода «Продажі / Нове звернення» з напрямком гайду, якщо відкритої немає.
 */
export async function handleGuideRequest(ex: Executor, input: { guide: string; contactId?: string | null; username?: string | null; name?: string | null; at?: Date; raw?: unknown }) {
  const g = await findGuide(ex, input.guide);
  if (!g) throw notFound(`Гайд «${input.guide}»`);
  const at = input.at ?? new Date();
  const username = normalizeUsername(input.username);
  if (!username && !input.contactId) throw notFound("Нік Instagram або contact_id");
  const account = g.channelAccountId
    ? (await ex.query.channelAccounts.findFirst({ where: eq(schema.channelAccounts.id, g.channelAccountId) }))!
    : (await ex.query.channelAccounts.findFirst({ where: and(eq(schema.channelAccounts.platform, "instagram"), eq(schema.channelAccounts.isActive, true)) }))
      ?? await ensureAccount(ex, { provider: "zernio", platform: "instagram", accountExternalId: "manychat", accountName: "Instagram (ManyChat)" });
  const { clientId } = await resolveIdentity(ex, account, {
    externalUserId: `manychat:${input.contactId ?? username}`, username, displayName: input.name ?? null,
  }, at, true);
  if (g.tagId) await ex.insert(schema.clientTags).values({ clientId, tagId: g.tagId }).onConflictDoNothing();

  const excluded = (await ex.query.clients.findFirst({ where: eq(schema.clients.id, clientId) }))?.excludedAt;
  let dealId: string | null = null;
  if (!excluded) {
    const open = await findOpenDeal(ex, clientId);
    const tp = await recordTouchpoint(ex, {
      clientId, dealId: open?.id ?? null, occurredAt: at, channelAccountId: account.id, inquiryType: "organic",
      referral: { utmSource: "manychat", utmContent: `guide:${g.slug}` }, directionId: g.directionId,
    });
    if (open) {
      dealId = open.id;
      if (!open.directionId && g.directionId) await ex.update(schema.deals).set({ directionId: g.directionId }).where(eq(schema.deals.id, open.id));
    } else {
      const { deal } = await createDeal(ex, SYSTEM, {
        clientId, inquiryType: "organic", isRepeat: await hasEarlierDeals(ex, clientId), directionId: g.directionId, at, touchpointId: tp.id,
      });
      dealId = deal.id;
      await ex.update(schema.touchpoints).set({ dealId }).where(eq(schema.touchpoints.id, tp.id));
    }
  }
  await ex.insert(schema.guideEvents).values({ guideId: g.id, clientId, kind: "sent", username, externalId: input.contactId ?? null, at, meta: (input.raw ?? null) as never });
  return { clientId, dealId, guide: g.slug };
}

/** Людина відкрила гайд: якщо в посиланні є нік - привʼязуємо до клієнта; повтори одного ніка за годину не рахуємо */
export async function logGuideOpen(ex: Executor, guideId: string, rawUsername: string | null, meta: Record<string, unknown>) {
  const username = normalizeUsername(rawUsername);
  if (username) {
    const recent = await ex.execute(sql`select 1 from guide_events where guide_id = ${guideId} and kind = 'opened' and username = ${username} and at > now() - interval '1 hour' limit 1`);
    if ((recent as unknown as unknown[]).length) return;
  }
  const client = username ? (await ex.execute(sql`select ci.client_id from channel_identities ci join channel_accounts a on a.id = ci.channel_account_id
      where a.platform = 'instagram' and ci.username = ${username} limit 1`) as unknown as { client_id: string }[])[0] : undefined;
  await ex.insert(schema.guideEvents).values({ guideId, clientId: client?.client_id ?? null, kind: "opened", username, meta: meta as never });
  // Відкрив - отже отримав
  const g = client ? await ex.query.guides.findFirst({ where: eq(schema.guides.id, guideId) }) : null;
  if (g) await guideEvent(ex, g, client!.client_id, "sent", new Date(), { byOpen: true });
}

/** Гайди клієнта для картки: який, коли надіслано, чи відкривав */
export async function clientGuides(ex: Executor, clientId: string) {
  return await ex.select({ country: schema.guides.country, title: schema.guides.title, slug: schema.guides.slug, kind: schema.guideEvents.kind, at: schema.guideEvents.at })
    .from(schema.guideEvents).innerJoin(schema.guides, eq(schema.guides.id, schema.guideEvents.guideId))
    .where(eq(schema.guideEvents.clientId, clientId)).orderBy(desc(schema.guideEvents.at)).limit(50);
}

/** Адреси гайдів у тексті або даних повідомлення: …/g/<адреса> (кнопка ManyChat, посилання менеджера) */
export function guideSlugsIn(...parts: unknown[]) {
  const out = new Set<string>();
  for (const p of parts) {
    if (p == null) continue;
    const t = typeof p === "string" ? p : JSON.stringify(p);
    for (const m of t.matchAll(/\/g\/([a-z0-9][a-z0-9-]{0,80})(?![a-z0-9-])/gi)) out.add(m[1]!.toLowerCase());
  }
  return [...out];
}

/** Гайд за кодовим словом: повідомлення збігається зі словом повністю або коротке («гайд Грузія», «Грузія 🔥») і містить його */
async function guideByKeyword(ex: Executor, text: string | null) {
  const t = normalizeKeyword(text);
  if (!t || t.length > 80) return null;
  const rows = await ex.execute(sql`select id, k from guides, unnest(keywords) k where deleted_at is null and storage_key is not null
    and (k = ${t} or (array_length(regexp_split_to_array(${t}::text, ' '), 1) <= 4 and (' ' || ${t}::text || ' ') like ('% ' || k || ' %')))
    order by (k = ${t}) desc, length(k) desc limit 1`) as unknown as { id: string; k: string }[];
  if (!rows[0]) return null;
  return (await ex.query.guides.findFirst({ where: eq(schema.guides.id, rows[0].id) })) ?? null;
}

/** Мітка гайду і напрямок відкритої угоди (якщо в угоді напрямку ще немає) */
async function applyGuide(ex: Executor, g: typeof schema.guides.$inferSelect, clientId: string, dealId: string | null) {
  if (g.tagId) await ex.insert(schema.clientTags).values({ clientId, tagId: g.tagId }).onConflictDoNothing();
  const deal = dealId ? await ex.query.deals.findFirst({ where: eq(schema.deals.id, dealId) }) : await findOpenDeal(ex, clientId);
  if (deal && !deal.directionId && g.directionId) await ex.update(schema.deals).set({ directionId: g.directionId }).where(eq(schema.deals.id, deal.id));
}

/** Подія гайду без повторів: та сама людина, гайд і вид за 6 годин рахуються один раз */
async function guideEvent(ex: Executor, g: typeof schema.guides.$inferSelect, clientId: string, kind: "requested" | "sent", at: Date, meta: Record<string, unknown>) {
  const recent = await ex.execute(sql`select 1 from guide_events where guide_id = ${g.id} and client_id = ${clientId} and kind = ${kind}
    and abs(extract(epoch from at - ${at.toISOString()}::timestamptz)) < 6 * 3600 limit 1`) as unknown as unknown[];
  if (recent.length) return false;
  await ex.insert(schema.guideEvents).values({ guideId: g.id, clientId, kind, at, meta: meta as never });
  return true;
}

/** За скільки після кодового слова наша відповідь вважається надсиланням гайду: ManyChat відповідає за секунди */
const REPLY_WINDOW = sql.raw(`interval '2 minutes'`);

/**
 * Запис 127: CRM сама розпізнає гайди в переписці (без «Зовнішнього запиту» ManyChat).
 * Вхідне від людини з кодовим словом → «запросив»; наше повідомлення з посиланням /g/<адреса> → «надіслано».
 */
export async function guideFromMessage(ex: Executor, m: {
  clientId: string; dealId: string | null; direction: "in" | "out"; text: string | null; meta?: Record<string, unknown> | null; at: Date; messageId?: string | null;
}) {
  const found: { slug: string; kind: "requested" | "sent" }[] = [];
  if (m.direction === "in") {
    const g = await guideByKeyword(ex, m.text);
    if (g) {
      if (await guideEvent(ex, g, m.clientId, "requested", m.at, { messageId: m.messageId ?? null, text: m.text?.slice(0, 200) ?? null })) found.push({ slug: g.slug, kind: "requested" });
      await applyGuide(ex, g, m.clientId, m.dealId);
      // Відповідь ManyChat могла прийти раніше за кодове слово
      const t = m.at.toISOString();
      const [reply] = await ex.execute(sql`select id, sent_at from messages where client_id = ${m.clientId} and direction = 'out'
        and sent_at between ${t}::timestamptz and ${t}::timestamptz + ${REPLY_WINDOW} order by sent_at limit 1`) as unknown as { id: string; sent_at: string }[];
      if (reply && await guideEvent(ex, g, m.clientId, "sent", new Date(reply.sent_at), { messageId: reply.id, byReply: true })) found.push({ slug: g.slug, kind: "sent" });
    }
  } else {
    // Кнопку ManyChat посередник часто віддає без посилання: наша відповідь одразу після кодового слова - це і є гайд (запис 128)
    const t = m.at.toISOString();
    const asked = await ex.execute(sql`select distinct g.slug from guide_events e join guides g on g.id = e.guide_id
      where e.client_id = ${m.clientId} and e.kind = 'requested' and g.deleted_at is null and e.at between ${t}::timestamptz - ${REPLY_WINDOW} and ${t}::timestamptz`) as unknown as { slug: string }[];
    for (const { slug } of asked) {
      const g = await guideBySlug(ex, slug);
      if (g && await guideEvent(ex, g, m.clientId, "sent", m.at, { messageId: m.messageId ?? null, byReply: true })) found.push({ slug, kind: "sent" });
    }
    for (const slug of guideSlugsIn(m.text, m.meta)) {
      const g = await guideBySlug(ex, slug);
      if (!g) continue;
      if (await guideEvent(ex, g, m.clientId, "sent", m.at, { messageId: m.messageId ?? null })) found.push({ slug, kind: "sent" });
      await applyGuide(ex, g, m.clientId, m.dealId);
    }
  }
  return found;
}

/**
 * Статистика гайдів за період (запис 127): по кожному гайду - скільки людей запросили, кому надіслали, скільки разів відкрили,
 * скільки з цих людей мають угоду після гайду і скільки внесли аванс після гайду (+ сума авансованих угод, EUR).
 */
export async function guideStats(ex: Executor, p: { from: Date; to: Date }) {
  const from = p.from.toISOString(), to = p.to.toISOString();
  return await ex.execute(sql`
    with ev as (
      select e.guide_id, e.client_id, min(e.at) as first_at from guide_events e
      where e.kind in ('requested', 'sent') and e.client_id is not null and e.at >= ${from}::timestamptz and e.at < ${to}::timestamptz
      group by 1, 2
    ),
    dl as (
      select ev.guide_id, ev.client_id, d.id as deal_id, d.advance_paid_at, d.amount_eur from ev
      join deals d on d.client_id = ev.client_id and d.deleted_at is null
        and (d.created_at >= ev.first_at - interval '1 day' or d.status = 'open' or coalesce(d.closed_at, now()) >= ev.first_at)
    )
    select g.id, g.country, g.title, g.slug, coalesce(g.keywords, '{}') as keywords, dir.name as direction,
      (select count(distinct e.client_id)::int from guide_events e where e.guide_id = g.id and e.kind = 'requested' and e.at >= ${from}::timestamptz and e.at < ${to}::timestamptz) as requested,
      (select count(distinct e.client_id)::int from guide_events e where e.guide_id = g.id and e.kind = 'sent' and e.at >= ${from}::timestamptz and e.at < ${to}::timestamptz) as sent,
      (select count(*)::int from guide_events e where e.guide_id = g.id and e.kind = 'opened' and e.at >= ${from}::timestamptz and e.at < ${to}::timestamptz) as opened,
      (select count(distinct ev.client_id)::int from ev where ev.guide_id = g.id) as people,
      (select count(distinct dl.deal_id)::int from dl where dl.guide_id = g.id) as deals,
      (select count(distinct dl.deal_id)::int from dl join ev on ev.guide_id = dl.guide_id and ev.client_id = dl.client_id
        where dl.guide_id = g.id and dl.advance_paid_at >= ev.first_at) as bookings,
      (select coalesce(sum(x.amount_eur), 0)::float from (select distinct dl.deal_id, dl.amount_eur from dl join ev on ev.guide_id = dl.guide_id and ev.client_id = dl.client_id
        where dl.guide_id = g.id and dl.advance_paid_at >= ev.first_at) x) as revenue
    from guides g left join directions dir on dir.id = g.direction_id
    where g.deleted_at is null
    order by requested desc, sent desc, g.country`) as unknown as {
      id: string; country: string; title: string | null; slug: string; keywords: string[]; direction: string | null;
      requested: number; sent: number; opened: number; people: number; deals: number; bookings: number; revenue: number;
    }[];
}

export type { Actor };
