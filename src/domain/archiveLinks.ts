/**
 * Архів Instagram ↔ живі чати (запис 129).
 * 1) Папка розмови в архіві названа транслітерованим імʼям («olena_222»), а не ніком. Через це різні люди з однаковим імʼям потрапили
 *    в одну картку. Один раз розділяємо такі розмови назад - кожна отримує свою картку.
 * 2) Та сама розмова в архіві й у живому чаті: однаковий текст у ту саму секунду в тому самому акаунті - це одна людина, картки склеюємо.
 * 3) Папка названа справжнім ніком - збіг з ніком живого чату теж надійний. Збіг лише за імʼям - підказка менеджеру.
 */
import { eq, sql } from "drizzle-orm";
import { db, schema, type Executor } from "../db/client";
import { SYSTEM } from "./audit";
import { tryAutoMerge } from "./autolink";
import { createClient, suggestDuplicate } from "./clients";
import { dedupeConversations } from "./dedupe";
import { looksLikeName, nickKey } from "./igNick";
import { givenNameOnly } from "./namesakes";
import { loadState, saveState } from "./syncState";

const KEY = "archive_links";
type State = { splitDone?: boolean; split?: number; linked?: number };
type Thread = { id: string; folder: string | null; title: string | null; name: string | null };
type Glued = { conv: string; conv_ext: string; client_id: string; account: string; thread: string; nick: string | null; overlap: boolean; kept: boolean };

let queue: { rows: Glued[]; threads: Map<string, Thread> } | null = null;

/** Крок розділення; повертає 0, коли все розділено */
export async function runArchiveSplit(limit = 100): Promise<number> {
  const st = await loadState<State>(db, KEY);
  if (st.splitDone) return 0;
  const [busy] = await db.execute(sql`select 1 from import_jobs where status in ('queued', 'running') limit 1`) as unknown as unknown[];
  if (busy) return 0;
  queue ??= await gluedThreads();
  const part = queue.rows.splice(0, limit);
  let split = 0;
  for (const g of part) {
    const t = queue.threads.get(g.thread);
    if (!t || !shouldSplit(g, t)) continue;
    await db.transaction((tx) => splitThread(tx, g, t));
    split++;
  }
  const splitDone = !queue.rows.length;
  if (splitDone) queue = null;
  await saveState(db, KEY, { ...st, split: (st.split ?? 0) + split, splitDone });
  return part.length || 1;
}

/** Розмови архіву, чиї повідомлення лежать у чужій розмові */
async function gluedThreads() {
  const rows = await db.execute(sql`with g as (
      select m.conversation_id as conv, split_part(m.external_id, ':', 2) as thread from messages m where m.external_id like 'archive:%' group by 1, 2
    ), seen as (
      select distinct m.conversation_id as conv, split_part(x.ref, ':', 2) as thread from messages m
        cross join lateral (values (m.meta->>'platformMessageId'), (m.meta->>'twinId')) x(ref) where x.ref like 'archive:%'
    ), dup as (
      select distinct m.conversation_id as conv, split_part(m.external_id, ':', 2) as thread from messages m where m.external_id like 'archive:%' and coalesce(m.meta->>'dupOf', '') <> ''
    )
    select g.conv, c.external_id as conv_ext, c.client_id, c.channel_account_id as account, g.thread, i.username as nick,
      exists (select 1 from seen s where s.conv = g.conv and s.thread = g.thread) or exists (select 1 from dup s where s.conv = g.conv and s.thread = g.thread) as overlap,
      exists (select 1 from channel_identities ai join client_merges cm on cm.undone_at is null and cm.reason not like '%нік Instagram%' and cm.snapshot->'identities' ? ai.id::text
        where ai.external_user_id = 'archive:' || g.thread and ai.channel_account_id = c.channel_account_id) as kept
    from g join conversations c on c.id = g.conv left join channel_identities i on i.id = c.identity_id
    where c.external_id <> 'archive:' || g.thread and c.client_id is not null`) as unknown as Glued[];
  const items = rows.length ? await db.execute(sql`select data->>'threadId' as id, data->>'username' as folder, data->>'title' as title,
      (select p from jsonb_array_elements_text(data->'participants') p where p is distinct from j.owner_name limit 1) as name
    from import_items i join import_jobs j on j.id = i.job_id`) as unknown as Thread[] : [];
  return { rows, threads: new Map(items.map((t) => [t.id, t])) };
}

function shouldSplit(g: Glued, t: Thread) {
  if (g.overlap || g.kept) return false;
  if (looksLikeName(t.folder, t.name ?? t.title)) return true;
  // Папка - справжній нік: та сама людина, якщо він збігається з ніком живого чату; дві розмови архіву з одним ніком - теж одна людина
  return !g.conv_ext.startsWith("archive:") && nickKey(g.nick) !== nickKey(t.folder);
}

async function splitThread(ex: Executor, g: Glued, t: Thread) {
  const ext = `archive:${t.id}`;
  const name = t.name && t.name !== "Користувач Instagram" ? t.name : t.title ?? t.folder ?? "Клієнт з архіву Instagram";
  const [first] = await ex.execute(sql`select min(sent_at) as at from messages where conversation_id = ${g.conv} and external_id like ${`${ext}:%`}`) as unknown as { at: string }[];
  const client = await createClient(ex, SYSTEM, { displayName: name, origin: "import", firstTouchAt: new Date(first!.at) });
  const [identity] = await ex.insert(schema.channelIdentities).values({ clientId: client.id, channelAccountId: g.account, externalUserId: ext, folderName: t.folder, displayName: name })
    .onConflictDoUpdate({ target: [schema.channelIdentities.channelAccountId, schema.channelIdentities.externalUserId], set: { clientId: client.id } }).returning();
  const [conv] = await ex.insert(schema.conversations).values({ channelAccountId: g.account, externalId: ext, kind: "direct", clientId: client.id, identityId: identity!.id, historySyncedAt: new Date() })
    .onConflictDoUpdate({ target: [schema.conversations.channelAccountId, schema.conversations.externalId], set: { clientId: client.id, identityId: identity!.id, mergedIntoId: null } }).returning();
  await ex.execute(sql`update messages set conversation_id = ${conv!.id}, client_id = ${client.id} where conversation_id = ${g.conv} and external_id like ${`${ext}:%`}`);
  for (const [c, cl] of [[conv!.id, client.id], [g.conv, g.client_id]]) {
    await ex.execute(sql`update conversations c set last_message_at = m.last, last_inbound_at = m.li, last_outbound_at = m.lo
      from (select max(sent_at) as last, max(sent_at) filter (where direction = 'in') as li, max(sent_at) filter (where direction = 'out') as lo from messages where conversation_id = ${c}) m where c.id = ${c}`);
    await ex.execute(sql`update clients set last_activity_at = coalesce((select max(sent_at) from messages where client_id = ${cl}), last_activity_at) where id = ${cl}`);
  }
}

type Pair = { a: string; b: string; hits: number; len: number; has_in: boolean };

/** Склеює картку з архіву (або з текстів Kommo) з карткою живого чату. За прохід - не більше limit карток, решта - наступного разу */
export async function linkArchive(ex: Executor, limit = 150): Promise<{ linked: number; suggested: number }> {
  let linked = 0, suggested = 0;
  const merge = async (a: string, b: string, why: string) => {
    if (linked >= limit) return null;
    const id = await ex.transaction((tx) => tryAutoMerge(tx, a, b, why)).catch(() => null);
    if (id) { linked++; await dedupeConversations(ex, { clientId: id }); }
    return id;
  };
  const same = await ex.execute(sql`select a.client_id as a, l.client_id as b, count(distinct date_trunc('second', am.sent_at))::int as hits, max(length(btrim(am.text)))::int as len, bool_or(am.direction = 'in') as has_in
    from conversations a join messages am on am.conversation_id = a.id and coalesce(btrim(am.text), '') <> ''
    join messages lm on floor(extract(epoch from lm.sent_at)) = floor(extract(epoch from am.sent_at))
      and lm.direction = am.direction and btrim(lm.text) = btrim(am.text) and lm.conversation_id <> am.conversation_id
    join conversations l on l.id = lm.conversation_id and l.channel_account_id = a.channel_account_id and l.merged_into_id is null and l.kind = 'direct'
      and l.client_id is not null and l.client_id <> a.client_id and l.external_id !~ '^(comments|lead|kommo):' and not (a.external_id like 'archive:%' and l.external_id like 'archive:%')
    where a.external_id ~ '^(archive|kommo):' and a.merged_into_id is null and a.client_id is not null
    group by 1, 2`) as unknown as Pair[];
  for (const p of clear(same)) {
    if (p.hits > 1 || p.has_in || p.len >= 12) await merge(p.a, p.b, "та сама переписка в архіві Instagram");
  }
  // Нік у назві папки
  const names = await ex.execute(sql`select distinct ai.client_id as a, li.client_id as b, ai.folder_name as folder, ai.display_name as name, li.display_name as live_name
    from channel_identities ai join channel_identities li on li.channel_account_id = ai.channel_account_id and li.external_user_id !~ '^(archive|kommo):' and li.username is not null
      and regexp_replace(lower(li.username), '[^a-z0-9]', '', 'g') = regexp_replace(lower(ai.folder_name), '[^a-z0-9]', '', 'g') and li.client_id <> ai.client_id
    join clients ca on ca.id = ai.client_id and ca.deleted_at is null join clients cl on cl.id = li.client_id and cl.deleted_at is null
    where ai.external_user_id like 'archive:%' and length(regexp_replace(lower(ai.folder_name), '[^a-z0-9]', '', 'g')) >= 4`) as unknown as { a: string; b: string; folder: string; name: string | null; live_name: string | null }[];
  for (const p of clear(names.map((n) => ({ ...n, hits: 1 })))) {
    if (!looksLikeName(p.folder, p.name)) await merge(p.a, p.b, "нік Instagram з архіву");
    else if (p.name && p.live_name && !givenNameOnly(p.name) && p.name.trim().toLowerCase() === p.live_name.trim().toLowerCase()) {
      await suggestDuplicate(ex, p.a, p.b, "Те саме імʼя в архіві Instagram і в чаті");
      suggested++;
    }
  }
  return { linked, suggested };
}

/** Лише однозначні пари: найкращий збіг для обох карток, без рівних суперників */
function clear<T extends { a: string; b: string; hits: number }>(pairs: T[]): T[] {
  const top = (key: "a" | "b") => {
    const m = new Map<string, { best: number; n: number }>();
    for (const p of pairs) {
      const c = m.get(p[key]);
      if (!c || p.hits > c.best) m.set(p[key], { best: p.hits, n: 1 }); else if (p.hits === c.best) c.n++;
    }
    return m;
  };
  const A = top("a"), B = top("b");
  return pairs.filter((p) => A.get(p.a)!.best === p.hits && A.get(p.a)!.n === 1 && B.get(p.b)!.best === p.hits && B.get(p.b)!.n === 1);
}

export async function archiveSplitDone(ex: Executor) {
  return !!(await loadState<State>(ex, KEY)).splitDone;
}
export function resetArchiveQueue() { queue = null; }
