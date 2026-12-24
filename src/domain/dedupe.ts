/**
 * Прибирання дублів переписки (записи 80-81). Нічого не видаляється: зайва копія повідомлення позначається meta.dupOf
 * (і не показується), а розмова-дубль - merged_into_id (її повідомлення переносяться в основну розмову).
 *
 * 1) Відлуння повідомлення з CRM: CRM зберегла відправлене з ID відповіді, а посередник повернув його ще раз з ID платформи.
 * 2) Архів Instagram і Zernio: те саме повідомлення з двох джерел (текст той самий, час у межах 5 с).
 * 3) Дві розмови одного клієнта в одному акаунті (архів + Zernio) - зливаються в одну.
 * 4) Вебхук і список чатів/історія посередника: те саме повідомлення під ID різного виду (запис 93).
 * 5) Те саме для фото, відео, дописів та історій без тексту: збіг ID платформи або пара за часом (запис 128).
 * 6) Копії з Kommo й архіву проти живих повідомлень, зокрема змінених, пересланих дописів і коментарів - copies.ts (запис 141).
 */
import { sql } from "drizzle-orm";
import type { Executor } from "../db/client";
import { markAllCopies, markCopies } from "./copies";
import { FREE_FILE } from "./ingest";

type R = { id: string };

/** 1 + 2 у межах розмов (усіх або однієї) */
async function markMessageDups(ex: Executor, conversationId?: string) {
  const conv = conversationId ? sql`and a.conversation_id = ${conversationId}` : sql``;
  // Відлуння: наше повідомлення з CRM (sender_type = user) і така сама вихідна копія від посередника
  const echoes = await ex.execute(sql`with pairs as (
      select distinct on (b.id) b.id as dup, a.id as keep, b.external_id as ext
      from messages a join messages b on b.conversation_id = a.conversation_id and b.id <> a.id
        and b.direction = 'out' and b.sender_type <> 'user' and regexp_replace(btrim(coalesce(b.text, '')), '\\s+', ' ', 'g') = regexp_replace(btrim(coalesce(a.text, '')), '\\s+', ' ', 'g')
        and b.sent_at between a.sent_at - interval '10 minutes' and a.sent_at + interval '10 minutes'
        and (coalesce(a.text, '') <> '' or abs(extract(epoch from b.sent_at - a.sent_at)) < 120)
      where a.direction = 'out' and a.sender_type = 'user' ${conv}
        and (a.meta->>'dupOf') is null and (b.meta->>'dupOf') is null
      order by b.id, abs(extract(epoch from b.sent_at - a.sent_at)))
    update messages m set meta = coalesce(m.meta, '{}'::jsonb) || jsonb_build_object('dupOf', p.keep::text)
    from pairs p where m.id = p.dup returning m.id, p.keep, p.ext`) as unknown as { id: string; keep: string; ext: string }[];
  for (const e of echoes) {
    await ex.execute(sql`update messages set meta = coalesce(meta, '{}'::jsonb) || jsonb_build_object('platformMessageId', ${e.ext}::text)
      where id = ${e.keep} and coalesce(meta->>'platformMessageId', '') = ''`);
  }
  // Архів проти живого джерела: залишаємо живе (у нього справжній ID для реакцій і редагувань)
  const archive = await ex.execute(sql`with pairs as (
      select distinct on (b.id) b.id as dup, a.id as keep
      from messages a join messages b on b.conversation_id = a.conversation_id and b.id <> a.id
        and b.direction = a.direction and coalesce(b.text, '') = coalesce(a.text, '')
        and b.sent_at between a.sent_at - interval '5 seconds' and a.sent_at + interval '5 seconds'
      where coalesce(a.meta->>'archive', '') <> 'true' and b.meta->>'archive' = 'true' ${conv}
        and (a.meta->>'dupOf') is null and (b.meta->>'dupOf') is null
      order by b.id, abs(extract(epoch from b.sent_at - a.sent_at)))
    update messages m set meta = coalesce(m.meta, '{}'::jsonb) || jsonb_build_object('dupOf', p.keep::text)
    from pairs p where m.id = p.dup returning m.id`) as unknown as R[];
  // Запис 93: те саме повідомлення з двох шляхів посередника (вебхук і список/історія) під ID різного виду
  const twins = await ex.execute(sql`with pairs as (
      select distinct on (b.id) b.id as dup, a.id as keep
      from messages a join messages b on b.conversation_id = a.conversation_id and b.id <> a.id
        and b.direction = a.direction and coalesce(a.text, '') <> '' and regexp_replace(btrim(coalesce(b.text, '')), '\\s+', ' ', 'g') = regexp_replace(btrim(coalesce(a.text, '')), '\\s+', ' ', 'g')
        and b.sent_at between a.sent_at - interval '3 minutes' and a.sent_at + interval '3 minutes'
        and (a.created_at, a.id) < (b.created_at, b.id)
        and (abs(length(a.external_id) - length(b.external_id)) > 3 or (a.external_id ~ '^[0-9a-f]+$') <> (b.external_id ~ '^[0-9a-f]+$'))
      where b.sender_type <> 'user' and (a.meta->>'dupOf') is null and (b.meta->>'dupOf') is null ${conv}
      order by b.id, abs(extract(epoch from b.sent_at - a.sent_at)))
    update messages m set meta = coalesce(m.meta, '{}'::jsonb) || jsonb_build_object('dupOf', p.keep::text)
    from pairs p where m.id = p.dup returning m.id`) as unknown as R[];
  // Запис 128: ID платформи з вебхука збігається з ID копії з історії - це точно те саме повідомлення, з текстом чи без
  const exact = await ex.execute(sql`with pairs as (
      select distinct on (b.id) b.id as dup, a.id as keep
      from messages a join messages b on b.conversation_id = a.conversation_id and b.external_id = a.meta->>'platformMessageId' and b.id <> a.id and b.direction = a.direction
      where b.sender_type <> 'user' and (a.meta->>'dupOf') is null and (b.meta->>'dupOf') is null ${conv}
      order by b.id, a.created_at)
    update messages m set meta = coalesce(m.meta, '{}'::jsonb) || jsonb_build_object('dupOf', p.keep::text)
    from pairs p where m.id = p.dup returning m.id`) as unknown as R[];
  return echoes.length + archive.length + twins.length + exact.length + await markFileTwins(ex, conversationId);
}

/**
 * Файли без тексту з двох джерел: у пару стають найближчі за часом (до 2 с) повідомлення з ID різного виду, кожне - лише раз,
 * тому альбом із кількох фото не злипається. За прохід знаходиться по одній парі на повідомлення, далі - решта альбому.
 */
async function markFileTwins(ex: Executor, conversationId?: string) {
  const conv = conversationId ? sql`and m.conversation_id = ${conversationId}` : sql``;
  let total = 0;
  for (let i = 0; i < 12; i++) {
    const rows = await ex.execute(sql`with free as (
        select m.id, m.conversation_id, m.direction, m.sent_at, m.created_at, m.external_id, m.sender_type, m.external_id ~ '^[0-9a-f]+$' as internal,
          coalesce(m.meta->>'platformMessageId', '') as pmid
        from messages m join channel_accounts ca on ca.provider = 'zernio' join conversations c on c.id = m.conversation_id and c.channel_account_id = ca.id
        where coalesce(btrim(m.text), '') = '' and ${FREE_FILE} ${conv}
      ), pairs as (
        select a.id as keep, b.id as dup, b.external_id as ext,
          row_number() over (partition by a.id order by abs(extract(epoch from b.sent_at - a.sent_at)), b.created_at, b.id) as ra,
          row_number() over (partition by b.id order by abs(extract(epoch from b.sent_at - a.sent_at)), a.created_at, a.id) as rb
        from free a join free b on b.conversation_id = a.conversation_id and b.direction = a.direction and a.internal and not b.internal
          and b.sent_at between a.sent_at - interval '2 seconds' and a.sent_at + interval '2 seconds'
          and (a.pmid in ('', b.external_id) or abs(extract(epoch from b.sent_at - a.sent_at)) < 0.05)
        where b.sender_type <> 'user'
      ), marked as (
        update messages m set meta = coalesce(m.meta, '{}'::jsonb) || jsonb_build_object('dupOf', p.keep::text) from pairs p where m.id = p.dup and p.ra = 1 and p.rb = 1 returning m.id
      )
      update messages m set meta = coalesce(m.meta, '{}'::jsonb) || jsonb_build_object('twinId', p.ext) from pairs p where m.id = p.keep and p.ra = 1 and p.rb = 1
      returning m.id`) as unknown as R[];
    total += rows.length;
    if (!rows.length) break;
  }
  return total;
}

/** 3: розмови-дублі одного клієнта в одному акаунті */
async function mergeDuplicateConversations(ex: Executor, clientId?: string) {
  const cl = clientId ? sql`and client_id = ${clientId}` : sql``;
  const groups = await ex.execute(sql`select client_id, channel_account_id,
      array_agg(id::text order by (external_id ~ '^(archive|kommo):'), (select count(*) from messages m where m.conversation_id = c.id) desc, created_at) as ids
    from conversations c where kind = 'direct' and client_id is not null and merged_into_id is null and external_id not like 'comments:%' and external_id not like 'lead:%' ${cl}
    group by client_id, channel_account_id having count(*) > 1`) as unknown as { client_id: string; channel_account_id: string; ids: string[] }[];
  let merged = 0;
  for (const g of groups) {
    const [keep, ...rest] = g.ids;
    for (const other of rest) {
      // Повідомлення переносимо і памʼятаємо звідки - якщо картку розʼєднають, вони повернуться (unfold.ts); однакові ID (те саме повідомлення в обох) лишаються в дублі
      await ex.execute(sql`update messages m set conversation_id = ${keep}, meta = jsonb_build_object('fromConv', ${other}::text) || coalesce(m.meta, '{}'::jsonb) where m.conversation_id = ${other}
        and not exists (select 1 from messages k where k.conversation_id = ${keep} and k.external_id = m.external_id)`);
      // Копії, що лишились, належать тому самому клієнту - без позначки вони задвоюють переписку в пошуку й підрахунках (запис 130)
      await ex.execute(sql`update messages m set meta = coalesce(m.meta, '{}'::jsonb) || jsonb_build_object('dupOf', k.id::text)
        from messages k where m.conversation_id = ${other} and k.conversation_id = ${keep} and k.external_id = m.external_id and coalesce(m.meta->>'dupOf', '') = ''`);
      await ex.execute(sql`update outbound_messages set conversation_id = ${keep} where conversation_id = ${other}`);
      await ex.execute(sql`update notes set conversation_id = ${keep} where conversation_id = ${other}`);
      await ex.execute(sql`update conversations k set
          last_message_at = greatest(k.last_message_at, o.last_message_at), last_inbound_at = greatest(k.last_inbound_at, o.last_inbound_at),
          last_outbound_at = greatest(k.last_outbound_at, o.last_outbound_at), unread_count = k.unread_count + o.unread_count
        from conversations o where k.id = ${keep} and o.id = ${other}`);
      await ex.execute(sql`insert into kommo_chat_links (chat_id, conversation_id, hits) select chat_id, ${keep}, hits from kommo_chat_links where conversation_id = ${other} on conflict do nothing`);
      await ex.execute(sql`update conversations set merged_into_id = ${keep}, unread_count = 0 where id = ${other}`);
      merged++;
    }
    await markMessageDups(ex, keep);
  }
  return merged;
}

/** Повне прибирання: worker раз на ~10 хв і після імпорту архіву / автозвʼязки */
export async function dedupeConversations(ex: Executor, opts: { clientId?: string; messages?: boolean } = {}) {
  const conversations = await mergeDuplicateConversations(ex, opts.clientId);
  const messages = opts.messages ? await markMessageDups(ex) + await markAllCopies(ex) : 0;
  return { conversations, messages };
}

/** Переписки, куди щойно щось записалось: копію прибираємо за хвилину, а не з повним проходом раз на 5 годин (запис 141) */
export async function dedupeRecent(ex: Executor, since: Date, limit = 200) {
  const rows = await ex.execute(sql`select conversation_id as id, client_id, max(created_at) as at from messages where created_at > ${since.toISOString()}::timestamptz
    group by 1, 2 order by 3 limit ${limit}`) as unknown as { id: string; client_id: string | null; at: string }[];
  let marked = 0;
  for (const id of new Set(rows.map((r) => r.id))) marked += await markMessageDups(ex, id);
  marked += await markCopies(ex, [...new Set(rows.flatMap((r) => r.client_id ?? []))]);
  // Порція повна - решта наступного разу з того самого місця
  return { marked, next: rows.length === limit ? new Date(rows[rows.length - 1]!.at) : null };
}
