/**
 * Свої контакти з Kommo (запис 129). Розсилки й відповіді йдуть людям, які вже зверталися, але їхні угоди лежать у воронках
 * турів Kommo, а в чаті Instagram видно лише нік - тому CRM вважала їх новими.
 *
 * Сильний ключ - час повідомлень: Kommo і Instagram записують те саме повідомлення з точністю до секунди. Якщо в чаті CRM і в чаті
 * Kommo збігаються секунда й напрямок повідомлень, це один чат, а отже одна людина. Тексти для цього не потрібні.
 *
 * Порядок (частинами, у фоні): свіжі повідомлення → минулі дні аж до початку Kommo → люди всіх воронок турів → тексти переписки,
 * якої немає в CRM. Угод з інших воронок Kommo не створюємо (рішення 12.12: на дошці лише «Головна воронка») - вони видні в шляху клієнта.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, schema, type Executor } from "../db/client";
import {
  contactFields, kommoChatEvents, kommoContacts, KommoForbidden, kommoLeadsByIds, kommoLeadsPage, kommoLeadsUpdated, kommoPipelines, kommoTalkMessages, kommoTalksByIds,
  type KommoChatEvent, type KommoLead,
} from "../connectors/kommoApi";
import type { MessageEvent } from "../connectors/types";
import { normalizeEmail, normalizePhone } from "../lib/contacts";
import { getSecret } from "../lib/settings";
import { SYSTEM } from "./audit";
import { SAME_KOMMO, tryAutoMerge } from "./autolink";
import { addContact, createClient, resolveClientId } from "./clients";
import { isStub, KOMMO, matchCopies, RANK, type Copy } from "./copies";
import { applyEvent, isPlaceholderName } from "./ingest";
import { findKommoClient, KOMMO_MAIN_PIPELINE } from "./kommo";
import { fixFirstContact, SUBSCRIBED } from "./firstContact";
import { loadState, saveState } from "./syncState";
import { alone } from "../lib/lock";

/** Воронки інших проєктів і партнерів - не клієнти турів */
const FOREIGN_PIPELINE = /wow_body|шоптенко|b2b/i;
const DAY = 86400;
/** Стільки порожніх днів поспіль означає, що старіших чатів у Kommo немає */
const EMPTY_DAYS = 60;
/** Звʼязок часто склеює картки - за один крок не більше, щоб черга повідомлень не чекала */
const LINK_LIMIT = 150;
const LIVE_EVERY_MS = 2 * 60_000;
const RETRY_MS = 60_000;
const DENIED_RETRY_MS = 60 * 60_000;

type State = {
  liveTo?: number; liveAt?: number;
  back?: { to: number; page: number; empty: number; done?: boolean };
  pipes?: { i: number; page: number; done?: boolean; tags?: boolean };
  leadsTo?: number; turn?: number;
  clientsDone?: boolean; linkedAt?: number;
  historyDeniedAt?: number | null; historyDone?: number;
  error?: string | null; errorAt?: number;
};
const KEY = "kommo_people";

/** Один крок фонової роботи; повертає, чи було що робити */
export const runKommoPeople = (now = Date.now(), fresh = false): Promise<number> => alone("kommo_people", async () => {
  if (!(await getSecret("KOMMO_TOKEN"))) return 0;
  const st = await loadState<State>(db, KEY);
  // Кнопка «Оновити дані»: свіжі повідомлення й угоди зараз, не чекаючи двох хвилин
  if (fresh) st.liveAt = 0;
  else if (st.errorAt && now - st.errorAt < RETRY_MS) return 0;
  try {
    const n = await step(st, now);
    if (st.error) { st.error = null; st.errorAt = 0; }
    await saveState(db, KEY, st);
    return n;
  } catch (e) {
    await saveState(db, KEY, { ...st, error: (e as Error).message.slice(0, 300), errorAt: now });
    throw e;
  }
});

async function step(st: State, now: number): Promise<number> {
  const sec = Math.floor(now / 1000);
  // 1. Свіже: нові повідомлення в Kommo - раз на 2 хв, щоб отримувачі розсилки впізнавались одразу
  if (now - (st.liveAt ?? 0) >= LIVE_EVERY_MS) {
    const from = (st.liveTo ?? sec - DAY) - 600;
    for (let page = 1; page <= 40; page++) {
      const r = await kommoChatEvents(from, sec, page);
      await storeEvents(r.events);
      if (!r.hasNext) break;
    }
    // Нові угоди Kommo з мітками: підписник має отримати свій тип одразу, а не за пів години (запис 130)
    await loadUpdatedLeads(st, sec);
    st.back ??= { to: from, page: 1, empty: 0 };
    st.liveTo = sec; st.liveAt = now;
    const linked = await linkKommoChats(db, { from: new Date((sec - 2 * DAY) * 1000), loadedFrom: new Date(st.back.to * 1000) });
    return 1 + linked + await linkSubscribers(db, new Date((sec - 2 * DAY) * 1000));
  }
  // 2. Минуле: день за днем назад
  const b = st.back!;
  if (!b.done) {
    // Минуле читається кілька годин, тому через раз догружаємо тексти вже впізнаних чатів - найсвіжіші першими
    st.turn = (st.turn ?? 0) + 1;
    if (st.turn % 2 === 0) { const n = await textsStep(st, now, { linkedOnly: true, loadedFrom: new Date(b.to * 1000) }); if (n) return n; }
    for (let i = 0; i < 8 && !b.done; i++) {
      const from = b.to - DAY;
      const r = await kommoChatEvents(from, b.to - 1, b.page);
      await storeEvents(r.events);
      if (r.hasNext) { b.page++; continue; }
      b.empty = r.events.length || b.page > 1 ? 0 : b.empty + 1;
      b.to = from; b.page = 1;
      if (b.empty >= EMPTY_DAYS) b.done = true;
    }
    await linkKommoChats(db, { from: new Date(b.to * 1000), to: new Date((b.to + 5 * DAY) * 1000), loadedFrom: new Date(b.to * 1000) });
    return 1;
  }
  const linkAll = () => linkKommoChats(db, { from: new Date(0), loadedFrom: new Date(b.to * 1000) });
  if (!st.linkedAt) {
    if (await linkAll() < LINK_LIMIT) st.linkedAt = now;
    return 1;
  }
  // 3. Люди з усіх воронок турів
  // Угоди, прочитані до запису 130, зберігались без міток - проходимо воронки ще раз
  if (!st.pipes?.tags) st.pipes = { i: 0, page: 1, tags: true };
  if (!st.pipes.done) {
    const pipelines = (await cachedPipelines()).filter((p) => !FOREIGN_PIPELINE.test(p.name));
    const p = pipelines[st.pipes.i];
    if (!p) { st.pipes.done = true; st.leadsTo ??= sec - DAY; return 1; }
    const { leads, hasNext } = await kommoLeadsPage(p.id, st.pipes.page);
    await storeLeads(leads);
    if (hasNext && leads.length) st.pipes.page++; else { st.pipes.i++; st.pipes.page = 1; }
    return 1;
  }
  if (!st.clientsDone) {
    const n = await linkSubscribers(db, new Date(0)) || await attachKommoContacts(150);
    if (!n) st.clientsDone = true;
    return 1;
  }
  // Повний прохід раз на пів години: у CRM могла догрузитись історія чатів, у Kommo - зʼявитись нові угоди
  if (now - st.linkedAt > 30 * 60_000) {
    await loadUpdatedLeads(st, sec);
    if (await linkAll() < LINK_LIMIT) { st.linkedAt = now; st.clientsDone = false; }
    return 1;
  }
  return textsStep(st, now, { linkedOnly: false, loadedFrom: new Date(b.to * 1000) });
}

/** 4. Тексти: лише якщо в інтеграції Kommo дозволено історію чатів */
async function textsStep(st: State, now: number, o: { linkedOnly: boolean; loadedFrom: Date }): Promise<number> {
  if (st.historyDeniedAt && now - st.historyDeniedAt < DENIED_RETRY_MS) return 0;
  try {
    const n = await loadKommoTexts(10, o);
    st.historyDeniedAt = null;
    st.historyDone = (st.historyDone ?? 0) + n;
    return n;
  } catch (e) {
    if (!(e instanceof KommoForbidden)) throw e;
    st.historyDeniedAt = now;
    return 0;
  }
}

async function loadUpdatedLeads(st: State, sec: number) {
  for (let page = 1; page <= 20; page++) {
    const r = await kommoLeadsUpdated(st.leadsTo ?? sec - DAY, page);
    await storeLeads(r.leads);
    if (!r.hasNext || !r.leads.length) break;
  }
  st.leadsTo = sec - 600;
}

let pipeCache: { at: number; list: Awaited<ReturnType<typeof kommoPipelines>> } | null = null;
async function cachedPipelines() {
  if (!pipeCache || Date.now() - pipeCache.at > 10 * 60_000) pipeCache = { at: Date.now(), list: await kommoPipelines() };
  return pipeCache.list;
}
export function clearKommoCache() { pipeCache = null; }

const chunk = <T>(a: T[], n: number) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

/** Повідомлення Kommo + розмови, контакти й угоди, яких CRM ще не знає */
async function storeEvents(events: KommoChatEvent[]) {
  if (!events.length) return;
  for (const part of chunk(events, 500)) {
    await db.insert(schema.kommoMessages).values(part.map((e) => ({ eventId: e.id, talkId: e.talkId, direction: e.direction, at: e.at }))).onConflictDoNothing();
  }
  const byTalk = new Map(events.map((e) => [e.talkId, e]));
  const ids = [...byTalk.keys()];
  const known = new Set((await db.select({ id: schema.kommoTalks.talkId }).from(schema.kommoTalks).where(inArray(schema.kommoTalks.talkId, ids))).map((r) => r.id));
  const fresh = ids.filter((id) => !known.has(id));
  if (!fresh.length) return;
  const talks: (typeof schema.kommoTalks.$inferInsert)[] = [];
  for (const part of chunk(fresh.filter((id) => id > 0), 80)) {
    const list = await kommoTalksByIds(part).catch((e) => { if (e instanceof KommoForbidden) return []; throw e; });
    for (const t of list) {
      talks.push({
        talkId: t.talk_id, chatId: t.chat_id || `talk:${t.talk_id}`, contactId: t.contact_id ?? byTalk.get(t.talk_id)?.contactId ?? null,
        leadId: t.entity_type && t.entity_type !== "lead" ? byTalk.get(t.talk_id)?.leadId ?? null : t.entity_id ?? byTalk.get(t.talk_id)?.leadId ?? null,
        origin: t.origin, sourceId: t.source_id, createdAt: t.created_at ? new Date(t.created_at * 1000) : null,
      });
    }
  }
  // Розмови, про які Kommo нічого не сказав, - тримаємо за угодою з події
  const got = new Set(talks.map((t) => t.talkId));
  for (const id of fresh.filter((x) => !got.has(x))) {
    const e = byTalk.get(id)!;
    talks.push({ talkId: id, chatId: e.leadId ? `lead:${e.leadId}` : `talk:${id}`, contactId: e.contactId, leadId: e.leadId, origin: e.origin, sourceId: null, createdAt: e.at });
  }
  // Контакти - раніше за розмови: щойно розмова збереглась, її вже можна звʼязувати
  const leadIds = [...new Set(talks.map((t) => t.leadId).filter((x): x is number => !!x))];
  const haveLeads = new Set(leadIds.length ? (await db.select({ id: schema.kommoLeadsTable.leadId }).from(schema.kommoLeadsTable).where(inArray(schema.kommoLeadsTable.leadId, leadIds))).map((r) => r.id) : []);
  for (const part of chunk(leadIds.filter((id) => !haveLeads.has(id)), 80)) await storeLeads(await kommoLeadsByIds(part));
  const noContact = talks.filter((t) => !t.contactId && t.leadId);
  if (noContact.length) {
    const rows = await db.select({ id: schema.kommoLeadsTable.leadId, c: schema.kommoLeadsTable.contactId }).from(schema.kommoLeadsTable).where(inArray(schema.kommoLeadsTable.leadId, noContact.map((t) => t.leadId!)));
    for (const t of noContact) t.contactId = rows.find((r) => r.id === t.leadId)?.c ?? null;
  }
  await storeContacts(talks.map((t) => t.contactId).filter((x): x is number => !!x));
  await db.insert(schema.kommoTalks).values(talks).onConflictDoNothing();
}

async function storeLeads(leads: KommoLead[]) {
  if (!leads.length) return;
  const names = new Map((await cachedPipelines()).flatMap((p) => [[`p${p.id}`, p.name] as const, ...p.statuses.map((s) => [`${p.id}:${s.id}`, s.name] as const)]));
  const main = (l: KommoLead) => { const c = l._embedded?.contacts ?? []; return (c.find((x) => x.is_main) ?? c[0])?.id ?? null; };
  await db.insert(schema.kommoLeadsTable).values(leads.map((l) => ({
    leadId: l.id, contactId: main(l), pipelineId: l.pipeline_id, pipeline: names.get(`p${l.pipeline_id}`) ?? "Kommo",
    status: names.get(`${l.pipeline_id}:${l.status_id}`) ?? "", tags: (l._embedded?.tags ?? []).map((t) => t.name), createdAt: new Date(l.created_at * 1000), updatedAt: new Date(l.updated_at * 1000),
  }))).onConflictDoUpdate({ target: schema.kommoLeadsTable.leadId, set: {
    contactId: sql`coalesce(excluded.contact_id, ${schema.kommoLeadsTable.contactId})`, pipelineId: sql`excluded.pipeline_id`, pipeline: sql`excluded.pipeline`,
    status: sql`excluded.status`, tags: sql`excluded.tags`, updatedAt: sql`excluded.updated_at`,
  } });
  await storeContacts(leads.map(main).filter((x): x is number => !!x));
}

async function storeContacts(all: number[]) {
  const ids = [...new Set(all)];
  if (!ids.length) return;
  const known = new Set((await db.select({ id: schema.kommoContactsTable.contactId }).from(schema.kommoContactsTable).where(inArray(schema.kommoContactsTable.contactId, ids))).map((r) => r.id));
  const fresh = ids.filter((id) => !known.has(id));
  if (!fresh.length) return;
  const list = await kommoContacts(fresh);
  if (!list.length) return;
  // Контакти «Головної воронки», завантажені раніше, вже мають картку
  const owners = await db.execute(sql`select custom_fields->>'kommoContactId' as k, id from clients
    where custom_fields->>'kommoContactId' in (${sql.join(list.map((c) => sql`${String(c.id)}`), sql`, `)}) and deleted_at is null and merged_into_id is null`) as unknown as { k: string; id: string }[];
  const owner = new Map(owners.map((o) => [Number(o.k), o.id]));
  await db.insert(schema.kommoContactsTable).values(list.map((c) => {
    const f = contactFields(c);
    return { contactId: c.id, name: c.name?.trim() || null, phones: f.phones, emails: f.emails, telegram: f.telegram, instagram: f.instagram,
      clientId: owner.get(c.id) ?? null, createdAt: c.created_at ? new Date(c.created_at * 1000) : null };
  })).onConflictDoNothing();
}

/** Який месенджер CRM може стояти за каналом Kommo; віджети (e-chat) - Telegram або WhatsApp */
const PLATFORM_OK = sql.raw(`(km.origin is null or case
  when km.origin ilike '%instagram%' then a.platform = 'instagram'
  when km.origin ilike '%facebook%' then a.platform = 'messenger'
  when km.origin = 'waba' or km.origin ilike '%whatsapp%' then a.platform = 'whatsapp'
  when km.origin ilike '%telegram%' then a.platform = 'telegram'
  else a.platform in ('telegram', 'whatsapp') end)`);

type Cand = { conv: string; client_id: string; account: string; platform: string; special: boolean; chat_id: string; secs: number[]; seen: number; linked: boolean };

/**
 * Звʼязує чати CRM з чатами Kommo за секундою й напрямком повідомлень. Два і більше збіги - той самий чат; один збіг приймаємо, лише якщо
 * в цю секунду і в CRM, і в Kommo було рівно одне таке повідомлення. Не звʼязуємо, якщо більшість повідомлень чату не збігається або
 * інший чат підходить так само добре. Один чат CRM може мати кілька чатів Kommo (після перепідключення каналу Kommo заводить новий).
 */
export async function linkKommoChats(ex: Executor, o: { from: Date; to?: Date; loadedFrom: Date; limit?: number }): Promise<number> {
  const limit = o.limit ?? LINK_LIMIT;
  const from = sql`${o.from.toISOString()}::timestamptz`, to = sql`${(o.to ?? new Date(Date.now() + DAY * 1000)).toISOString()}::timestamptz`;
  const loaded = sql`${o.loadedFrom.toISOString()}::timestamptz`;
  const rows = await ex.execute(sql`with scope as (
      select distinct t.chat_id from kommo_messages k join kommo_talks t on t.talk_id = k.talk_id where k.at >= ${from} and k.at <= ${to} and t.contact_id is not null
    ), km as materialized (
      select distinct t.chat_id, t.origin, k.direction, k.at from scope s join kommo_talks t on t.chat_id = s.chat_id join kommo_messages k on k.talk_id = t.talk_id
    ), span as materialized (select chat_id, min(at) as first, max(at) as last from km group by chat_id
    ), hit as (
      select distinct km.chat_id, c.id as conv, c.client_id, c.channel_account_id as account, c.external_id ~ '^(archive|kommo):' as special, a.platform::text as platform,
        extract(epoch from km.at)::bigint * case km.direction when 'in' then 1 else -1 end as sec
      from km join messages m on floor(extract(epoch from m.sent_at)) = extract(epoch from km.at) and m.direction = km.direction
      join conversations c on c.id = m.conversation_id and c.kind = 'direct' and c.merged_into_id is null and c.client_id is not null and c.external_id !~ '^(comments|lead):'
      join channel_accounts a on a.id = c.channel_account_id
      where ${PLATFORM_OK}
    ), pair as materialized (select conv, client_id, account, platform, special, chat_id, array_agg(sec::float8) as secs from hit group by 1, 2, 3, 4, 5, 6)
    select p.*, exists (select 1 from kommo_chat_links l where l.chat_id = p.chat_id and l.conversation_id = p.conv) as linked,
      (select count(distinct (m.direction, date_trunc('second', m.sent_at))) from messages m where m.conversation_id = p.conv
        and m.sent_at >= greatest(s.first - interval '1 day', ${loaded}) and m.sent_at < s.last + interval '1 day')::int as seen
    from pair p join span s on s.chat_id = p.chat_id`) as unknown as Cand[];
  const chatsAt = new Map<string, Set<string>>(), clientsAt = new Map<string, Set<string>>(), byConv = new Map<string, Cand[]>(), byChat = new Map<string, Cand[]>();
  const add = <K, V>(m: Map<K, Set<V>>, k: K, v: V) => { const s = m.get(k); if (s) s.add(v); else m.set(k, new Set([v])); };
  for (const r of rows) {
    for (const s of r.secs) { add(chatsAt, `${r.platform}:${s}`, r.chat_id); add(clientsAt, `${r.platform}:${s}`, r.client_id); }
    byConv.set(r.conv, [...(byConv.get(r.conv) ?? []), r]);
    byChat.set(r.chat_id, [...(byChat.get(r.chat_id) ?? []), r]);
  }
  let linked = 0;
  for (const list of byConv.values()) {
    if (linked >= limit) break;
    const covered = new Set(list.filter((r) => r.linked).flatMap((r) => r.secs));
    const rest = list.filter((r) => !r.linked).sort((x, y) => y.secs.length - x.secs.length);
    for (const c of rest) {
      const secs = c.secs.filter((s) => !covered.has(s));
      if (!secs.length) continue;
      const mine = new Set(secs);
      if (rest.some((r) => r !== c && !r.linked && r.secs.filter((s) => mine.has(s)).length >= secs.length && r.secs.length >= c.secs.length)) continue;
      const alone = secs.some((s) => chatsAt.get(`${c.platform}:${s}`)!.size === 1 && clientsAt.get(`${c.platform}:${s}`)!.size === 1);
      const inbound = secs.filter((s) => s > 0).length;
      const share = c.secs.length / Math.max(c.seen, 1);
      const ok = secs.length > 1 ? share >= 0.3 && (inbound > 0 || alone || secs.length > 2) : alone && share >= 0.5 && c.platform !== "telegram";
      // Чат Kommo вже належить іншій людині з того самого акаунта: без двох збігів вхідних не чіпаємо
      const taken = byChat.get(c.chat_id)!.some((r) => r.linked && r.account === c.account && r.special === c.special && r.client_id !== c.client_id);
      if (!ok || (taken && inbound < 2)) continue;
      await ex.transaction((tx) => bindChat(tx, c));
      c.linked = true;
      for (const s of secs) covered.add(s);
      linked++;
    }
  }
  return linked;
}

async function bindChat(ex: Executor, c: Cand) {
  await ex.insert(schema.kommoChatLinks).values({ chatId: c.chat_id, conversationId: c.conv, hits: c.secs.length }).onConflictDoNothing();
  const [k] = await ex.select({ contactId: schema.kommoContactsTable.contactId, clientId: schema.kommoContactsTable.clientId, name: schema.kommoContactsTable.name })
    .from(schema.kommoTalks).innerJoin(schema.kommoContactsTable, eq(schema.kommoContactsTable.contactId, schema.kommoTalks.contactId))
    .where(eq(schema.kommoTalks.chatId, c.chat_id)).orderBy(sql`${schema.kommoTalks.talkId} desc`).limit(1);
  if (k) await bindContact(ex, c.client_id, k);
}

async function bindContact(ex: Executor, client: string, k: { contactId: number; clientId: string | null; name: string | null }) {
  // За цей прохід картку могли вже склеїти з іншою
  let clientId = await resolveClientId(ex, client);
  const owner = k.clientId ? await resolveClientId(ex, k.clientId) : null;
  if (owner && owner !== clientId) {
    const merged = await tryAutoMerge(ex, owner, clientId, SAME_KOMMO);
    if (!merged) return false;
    clientId = merged;
  }
  await adoptContact(ex, clientId, k.contactId, k.name);
  await fixFirstContact(ex, clientId);
  return true;
}

/**
 * Новий підписник Instagram (запис 130): Kommo заводить угоду з міткою «Subscribe_…», названу його ніком, і за хвилину бот шле вітання.
 * Час вітання в Kommo і в Instagram розходиться на 2-3 с, тому звʼязуємо за ніком і вітанням у перші 15 хвилин після підписки.
 */
export async function linkSubscribers(ex: Executor, from: Date): Promise<number> {
  const rows = await ex.execute(sql`select distinct on (k.contact_id) k.contact_id as id, k.client_id as owner, k.name, i.client_id as client
    from kommo_leads l join kommo_contacts k on k.contact_id = l.contact_id and k.name is not null
    join channel_identities i on lower(i.username) = lower(ltrim(k.name, '@')) and i.client_id is distinct from k.client_id
    join channel_accounts a on a.id = i.channel_account_id and a.platform = 'instagram'
    where ${SUBSCRIBED} and l.created_at >= ${from.toISOString()}::timestamptz
      and exists (select 1 from conversations c join messages m on m.conversation_id = c.id where c.identity_id = i.id and m.direction = 'out'
        and m.sent_at between l.created_at - interval '1 minute' and l.created_at + interval '15 minutes')
    order by k.contact_id, l.created_at limit ${LINK_LIMIT}`) as unknown as { id: number; owner: string | null; name: string; client: string }[];
  let done = 0;
  for (const r of rows) if (await ex.transaction((tx) => bindContact(tx, r.client, { contactId: r.id, clientId: r.owner, name: r.name }))) done++;
  return done;
}

/** Картка отримує контакт Kommo: ідентифікатор, імʼя замість ніка, дату першого звернення */
async function adoptContact(ex: Executor, clientId: string, contactId: number, name: string | null) {
  await ex.update(schema.kommoContactsTable).set({ clientId, checkedAt: new Date() }).where(eq(schema.kommoContactsTable.contactId, contactId));
  const c = await ex.query.clients.findFirst({ where: eq(schema.clients.id, clientId) });
  if (!c) return;
  const cf = (c.customFields ?? {}) as Record<string, unknown>;
  const nicks = (await ex.select({ u: schema.channelIdentities.username }).from(schema.channelIdentities).where(eq(schema.channelIdentities.clientId, clientId))).map((r) => r.u?.toLowerCase());
  const isNick = (v: string) => isPlaceholderName(v) || nicks.includes(v.toLowerCase().replace(/^@/, ""));
  await ex.update(schema.clients).set({
    ...(cf.kommoContactId ? {} : { customFields: { ...cf, kommoContactId: String(contactId) } }),
    ...(name && isNick(c.displayName) && !isNick(name) ? { displayName: name } : {}),
    firstTouchAt: sql`least(${schema.clients.firstTouchAt}, (select min(l.created_at) from kommo_leads l where l.contact_id = ${contactId}))`,
  }).where(eq(schema.clients.id, clientId));
}

/**
 * Люди з воронок турів, яких у CRM ще немає: шукаємо за телефоном і ніком, інакше створюємо картку без угоди.
 * Контакти останніх двох днів не чіпаємо - їхній чат саме приходить і звʼяжеться сам.
 */
async function attachKommoContacts(limit: number): Promise<number> {
  const rows = await db.execute(sql`select k.contact_id as id, k.name, k.phones, k.emails, k.telegram, k.instagram, l.first,
      l.pipelines from kommo_contacts k
    join lateral (select min(created_at) as first, array_agg(distinct pipeline) as pipelines, bool_or(pipeline_id = ${KOMMO_MAIN_PIPELINE}) as main from kommo_leads where contact_id = k.contact_id) l on l.first is not null
    where k.client_id is null and k.checked_at is null and l.first < now() - interval '2 days' limit ${limit}`) as unknown as
    { id: number; name: string | null; phones: string[]; emails: string[]; telegram: string | null; instagram: string | null; first: string; pipelines: string[] }[];
  for (const r of rows) {
    await db.transaction(async (tx) => {
      if (r.pipelines.every((p) => FOREIGN_PIPELINE.test(p))) {
        await tx.update(schema.kommoContactsTable).set({ checkedAt: new Date() }).where(eq(schema.kommoContactsTable.contactId, r.id));
        return;
      }
      let clientId = await findKommoClient(tx, r.id, r);
      if (!clientId) {
        const name = r.name ?? "Клієнт з Kommo";
        const c = await createClient(tx, SYSTEM, { displayName: name, phone: r.phones[0] ?? null, email: r.emails[0] ?? null, origin: "import", firstTouchAt: new Date(r.first) });
        clientId = c.id;
        // Однакові імена без прізвища - не привід для підказки дубля
        if (!/\S\s+\S/.test(name)) await tx.update(schema.clients).set({ customFields: { kommoNameChecked: "1" } }).where(eq(schema.clients.id, c.id));
      }
      for (const p of r.phones) { const v = normalizePhone(p); if (v) await addContact(tx, clientId, "phone", v, "import"); }
      for (const e of r.emails) { const v = normalizeEmail(e); if (v) await addContact(tx, clientId, "email", v, "import"); }
      await adoptContact(tx, clientId, r.id, r.name);
    });
  }
  return rows.length;
}

type TalkRow = { talk_id: number; chat_id: string; contact_id: number | null; source_id: number | null; origin: string | null; conv: string | null; client_id: string | null; name: string | null; gap: boolean };

/** Догружає з Kommo тексти, яких у CRM немає: спершу звʼязані чати, де останнім часом писали (зокрема розсилки), потім чати, яких у CRM не було зовсім */
async function loadKommoTexts(limit: number, o: { linkedOnly: boolean; loadedFrom: Date }): Promise<number> {
  const rows = await db.execute(sql`with next as (
      select t.*, c.id as conv, c.last_message_at as active from kommo_talks t left join lateral (select c.id, c.last_message_at from kommo_chat_links l join conversations c on c.id = l.conversation_id and c.merged_into_id is null
        where l.chat_id = t.chat_id order by (c.external_id ~ '^(archive|kommo):'), c.created_at limit 1) c on true
      where t.history_at is null and t.talk_id > 0 and t.created_at < now() - interval '1 hour' and (c.id is not null or t.origin ilike '%instagram%' or t.origin ilike '%facebook%' or t.origin = 'waba')
        and (c.id is not null or ${!o.linkedOnly} and exists (select 1 from kommo_contacts kc where kc.contact_id = t.contact_id and kc.client_id is not null))
      order by (c.id is null), c.last_message_at desc nulls last, t.created_at desc limit 200)
    select n.talk_id, n.chat_id, n.contact_id, n.source_id, n.origin, n.conv, kc.client_id, kc.name,
      n.conv is null or n.created_at < ${o.loadedFrom.toISOString()}::timestamptz or exists (select 1 from kommo_messages k where k.talk_id = n.talk_id and k.at < now() - interval '1 hour' and not exists (
        select 1 from messages m where m.conversation_id = n.conv and m.direction = k.direction and m.sent_at >= k.at - interval '1 second' and m.sent_at < k.at + interval '2 seconds')) as gap
    from next n left join kommo_contacts kc on kc.contact_id = n.contact_id order by (n.conv is null), n.active desc nulls last, n.created_at desc`) as unknown as TalkRow[];
  const full = rows.filter((r) => !r.gap).map((r) => r.talk_id);
  if (full.length) await db.update(schema.kommoTalks).set({ historyAt: new Date() }).where(inArray(schema.kommoTalks.talkId, full));
  const todo = rows.filter((r) => r.gap).slice(0, limit);
  for (const t of todo) {
    await loadTalk(t);
    await db.update(schema.kommoTalks).set({ historyAt: new Date() }).where(eq(schema.kommoTalks.talkId, t.talk_id));
  }
  return todo.length + full.length;
}

async function loadTalk(t: TalkRow) {
  const texts = [];
  for (let page = 1; page <= 40; page++) {
    const r = await kommoTalkMessages(t.talk_id, page);
    texts.push(...r.messages);
    if (!r.hasNext) break;
  }
  const good = texts.filter((m) => m.delivery_status !== "error");
  if (!good.length) return;
  // Чату в CRM немає: заводимо його в акаунті, через який ішла переписка (його видно з уже звʼязаних чатів того самого джерела)
  let conv = t.conv ? await db.query.conversations.findFirst({ where: eq(schema.conversations.id, t.conv) }) : undefined;
  const accountId = conv?.channelAccountId ?? await accountForSource(t.source_id);
  const account = accountId ? await db.query.channelAccounts.findFirst({ where: eq(schema.channelAccounts.id, accountId) }) : undefined;
  if (!account) return;
  await db.transaction(async (tx) => {
    let externalUserId = `kommo:${t.contact_id}`;
    if (conv?.identityId) externalUserId = (await tx.query.channelIdentities.findFirst({ where: eq(schema.channelIdentities.id, conv.identityId) }))?.externalUserId ?? externalUserId;
    else {
      const clientId = await resolveClientId(tx, conv?.clientId ?? t.client_id!);
      await tx.insert(schema.channelIdentities).values({ clientId, channelAccountId: account.id, externalUserId, displayName: t.name }).onConflictDoNothing();
    }
    // Що вже є в цієї людини в цьому акаунті: у чаті й під дописами (коментар Kommo теж віддає як повідомлення)
    const clientId = conv?.clientId ?? t.client_id;
    const have = clientId ? await tx.execute(sql`select m.id, m.direction, extract(epoch from m.sent_at)::float8 * 1000 as at, ${RANK} as rank, m.text, c.external_id like 'comments:%' as comment,
        m.meta->>'dupOf' as "dupOf", (select count(*) from attachments a where a.message_id = m.id)::int as files
      from messages m join conversations c on c.id = m.conversation_id where m.client_id = ${clientId} and c.channel_account_id = ${account.id} and c.kind = 'direct'
        and coalesce(m.meta->>'type', '') = ''`) as unknown as (Copy & { direction: "in" | "out" })[] : [];
    const news = good.map((m) => {
      const direction = m.type === "incoming" ? "in" as const : "out" as const;
      const media = m.message_type === "picture" ? "photo" : m.message_type === "voice" ? "audio" : m.message_type;
      const stub = isStub(m.text);
      return { m, direction, text: stub ? null : m.text?.trim() || null, kind: stub ? "file" : media && media !== "text" ? media : null };
    }).filter((x) => x.text || x.kind).sort((x, y) => x.m.created_at - y.m.created_at);
    const copies = new Set((["in", "out"] as const).flatMap((d) => [...matchCopies([
      ...have.filter((r) => r.direction === d).map((r) => ({ ...r, at: Number(r.at) })),
      ...news.filter((x) => x.direction === d).map((x) => ({ id: `new:${x.m.id}`, at: x.m.created_at * 1000, rank: KOMMO, text: x.text, files: x.kind ? 1 : 0, comment: false })),
    ]).keys()]));
    for (const { m, direction, text, kind } of news) {
      if (copies.has(`new:${m.id}`)) continue;
      const ev: MessageEvent = {
        kind: "message", provider: account.provider as MessageEvent["provider"], platform: account.platform as MessageEvent["platform"],
        accountExternalId: account.externalId, accountName: account.name, conversationExternalId: conv?.externalId ?? `kommo:${t.chat_id}`, conversationKind: "direct",
        contact: { externalUserId }, history: true, referral: null,
        message: {
          externalId: `kommo:${m.id}`, direction, senderType: direction === "in" ? "client" : "native_app", text, sentAt: new Date(m.created_at * 1000), attachments: [],
          meta: { archive: true, kommo: true, ...(kind ? { media: [kind] } : {}) },
        },
      };
      await applyEvent(tx, ev);
    }
    if (!conv) {
      conv = await tx.query.conversations.findFirst({ where: and(eq(schema.conversations.channelAccountId, account.id), eq(schema.conversations.externalId, `kommo:${t.chat_id}`)) });
      if (conv) {
        await tx.update(schema.conversations).set({ historySyncedAt: new Date() }).where(eq(schema.conversations.id, conv.id));
        await tx.insert(schema.kommoChatLinks).values({ chatId: t.chat_id, conversationId: conv.id, hits: 0 }).onConflictDoNothing();
      }
    }
  });
}

async function accountForSource(sourceId: number | null): Promise<string | null> {
  if (!sourceId) return null;
  const [r] = await db.execute(sql`select c.channel_account_id as id from kommo_talks t join kommo_chat_links l on l.chat_id = t.chat_id join conversations c on c.id = l.conversation_id
    where t.source_id = ${sourceId} group by 1 order by count(*) desc limit 1`) as unknown as { id: string }[];
  return r?.id ?? null;
}

/** Для екрана «Інтеграції» і коннектора: що вже зроблено */
export async function kommoPeopleStatus(ex: Executor) {
  const st = await loadState<State>(ex, KEY);
  const [n] = await ex.execute(sql`select (select count(*) from kommo_contacts)::int as contacts, (select count(*) from kommo_contacts where client_id is not null)::int as contacts_in_crm,
    (select count(*) from kommo_leads)::int as leads, (select count(*) from kommo_messages)::int as messages, (select min(at) from kommo_messages) as messages_from,
    (select count(distinct conversation_id) from kommo_chat_links)::int as chats_linked,
    (select count(*) from messages where meta->>'kommo' = 'true')::int as texts_loaded, (select count(*) from kommo_talks where history_at is null)::int as talks_left`) as unknown as
    { contacts: number; contacts_in_crm: number; leads: number; messages: number; messages_from: string | null; chats_linked: number; texts_loaded: number; talks_left: number }[];
  return {
    ...n!, stage: !st.back ? "waiting" : !st.back.done ? "messages" : !st.pipes?.done ? "people" : "ready",
    historyDenied: !!st.historyDeniedAt, error: st.error ?? null, lastSync: st.liveAt ? new Date(st.liveAt).toISOString() : null,
  };
}
