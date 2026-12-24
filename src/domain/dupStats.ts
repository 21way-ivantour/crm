/**
 * Чи лишились дублі (запис 141): рахуємо після прибирання, показуємо в стані CRM. Копія повідомлення - той самий бік, та сама людина
 * і акаунт, час у межах 2 с; копія людини - дві картки з тим самим ніком в одному месенджері; копія угоди - дві
 * відкриті в одній воронці або дві, створені майже одночасно.
 */
import { sql } from "drizzle-orm";
import type { Executor } from "../db/client";
import { loadState, saveState } from "./syncState";

const KEY = "duplicates";
/** Звідки повідомлення: Kommo, архів Instagram, внутрішній ID посередника чи ID месенджера */
const SOURCE = (a: string) => sql.raw(`case when ${a} like 'kommo:%' then 'kommo' when ${a} like 'archive:%' then 'archive' when ${a} ~ '^[0-9a-f]{24}$' then 'inner' else 'platform' end`);

export async function measureDuplicates(ex: Executor) {
  const messages = await ex.execute(sql`with m as (
      select m.id, m.client_id, m.direction, m.sent_at, m.external_id, m.conversation_id, c.channel_account_id as account, c.external_id as chat, c.merged_into_id is not null as merged,
        a.platform::text as platform, regexp_replace(btrim(coalesce(m.text, '')), '\\s+', ' ', 'g') as text, m.meta->>'platformMessageId' as pmid, m.meta->>'twinId' as twin
      from messages m join conversations c on c.id = m.conversation_id and c.kind = 'direct' join channel_accounts a on a.id = c.channel_account_id
      where m.client_id is not null and m.deleted_at is null and coalesce(m.meta->>'dupOf', '') = '' and m.meta->>'type' is distinct from 'reaction'
    ), p as (
      select m.*, lag(external_id) over w as ext2, lag(sent_at) over w as at2, lag(text) over w as text2, lag(conversation_id) over w as conv2, lag(chat) over w as chat2, lag(merged) over w as merged2, lag(pmid) over w as pmid2, lag(twin) over w as twin2
      from m window w as (partition by client_id, account, direction order by sent_at, id)
    )
    select platform, direction, least(${SOURCE("external_id")}, ${SOURCE("ext2")}) || ' + ' || greatest(${SOURCE("external_id")}, ${SOURCE("ext2")}) as sources,
      case when text = '' and text2 = '' then 'empty' when text = '' or text2 = '' then 'one_empty' when text = text2 then 'same' else 'different' end as text,
      case when sent_at = at2 then '0' when sent_at - at2 <= interval '1 second' then '1s' else '2s' end as gap,
      conversation_id = conv2 as one_chat, merged or merged2 as merged_chat, (chat like 'comments:%') <> (chat2 like 'comments:%') as comment_and_chat, external_id = ext2 as one_id,
      pmid is not null or pmid2 is not null as has_pmid, twin is not null or twin2 is not null as has_twin, count(*)::int as n
    from p where sent_at - at2 <= interval '2 seconds' and (text = text2 or ${SOURCE("external_id")} <> ${SOURCE("ext2")}) group by 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11 order by n desc limit 40`) as unknown as object[];
  const [people] = await ex.execute(sql`with i as (
      select a.platform::text as platform, lower(i.username) as nick, lower(btrim(i.display_name)) as name, i.client_id, i.external_user_id ~ '^(archive|kommo):' as past, i.channel_account_id as account
      from channel_identities i join channel_accounts a on a.id = i.channel_account_id join clients c on c.id = i.client_id and c.deleted_at is null
    ) select (select count(*) from (select 1 from i where coalesce(nick, '') <> '' group by platform, nick having count(distinct client_id) > 1) x)::int as same_nick,
      (select count(*) from (select 1 from i where name ~ '\\S\\s+\\S' group by account, name having count(distinct client_id) > 1 and bool_or(past) and bool_or(not past)) x)::int as same_name_past_and_live,
      (select count(*) from (select 1 from deals where status = 'open' and deleted_at is null group by client_id, pipeline_id having count(*) > 1) x)::int as open_deals_twice,
      (select count(*) from (select 1 from deals where deleted_at is null and created_at > now() - interval '120 days' group by client_id having count(*) > 1) x)::int as clients_with_two_deals,
      (select count(*) from duplicate_suggestions where status = 'open')::int as suggestions`) as unknown as object[];
  const deals = await ex.execute(sql`select (x.custom_fields ? 'kommo') || ' + ' || (y.custom_fields ? 'kommo') as from_kommo, x.status || ' + ' || y.status as status,
      case when y.created_at - x.created_at <= interval '10 minutes' then '10m' when y.created_at - x.created_at <= interval '1 day' then '1d' else '30d' end as gap, count(*)::int as n
    from deals x join deals y on y.client_id = x.client_id and y.pipeline_id = x.pipeline_id and y.deleted_at is null and (y.created_at, y.id) > (x.created_at, x.id) and y.created_at - x.created_at <= interval '30 days'
    where x.deleted_at is null and x.created_at > now() - interval '400 days' group by 1, 2, 3 order by n desc limit 30`) as unknown as object[];
  const [folded] = await ex.execute(sql`select count(*)::int as n from deals where delete_reason like 'Копія з Kommo%'`) as unknown as { n: number }[];
  const [marked] = await ex.execute(sql`select count(*)::int as n from messages where coalesce(meta->>'dupOf', '') <> ''`) as unknown as { n: number }[];
  const merges = await measureMerges(ex);
  const out = { at: new Date().toISOString(), messages, people, deals, folded_deals: folded?.n ?? 0, marked: marked?.n ?? 0, ...merges };
  await saveState(ex, KEY, out);
  return out;
}

/** Причина обʼєднання без дати - щоб рахувати однакові разом */
const WHY = sql.raw(`case when g.reason like 'Автозвʼязка:%' then g.reason else regexp_replace(g.reason, ':.*$', '') end`);

/**
 * Зворотна помилка - різні люди в одній картці. У людини в одному нашому акаунті один чат, тому дві розмови архіву чи два живі
 * профілі того самого акаунта в одній картці означають, що склеїли тезок. Рахуємо такі картки і чим саме їх склеєно.
 */
async function measureMerges(ex: Executor) {
  const merges = await ex.execute(sql`select ${WHY} as reason, g.by_user_id is not null as by_person, g.undone_at is not null as undone, count(*)::int as n, min(g.created_at) as first, max(g.created_at) as last
    from client_merges g group by 1, 2, 3 order by n desc limit 40`) as unknown as object[];
  const glued = await ex.execute(sql`with k as (
      select i.client_id, i.channel_account_id as account, case when i.external_user_id like 'archive:%' then 'archive' when i.external_user_id like 'kommo:%' then 'kommo' else 'live' end as kind, count(distinct i.external_user_id) as n
      from channel_identities i join clients c on c.id = i.client_id and c.deleted_at is null group by 1, 2, 3
    ) select a.platform::text as platform, k.kind, count(distinct k.client_id)::int as cards, max(k.n)::int as most, w.reasons, (array_agg(k.client_id::text order by k.n desc))[1:3] as examples
    from k join channel_accounts a on a.id = k.account
      left join lateral (select coalesce(string_agg(distinct ${WHY}, ' + '), 'без обʼєднань') as reasons from client_merges g where g.primary_client_id = k.client_id and g.undone_at is null) w on true
    where k.n > 1 group by 1, 2, 5 order by cards desc limit 40`) as unknown as object[];
  return { merges, glued };
}

export const duplicatesState = (ex: Executor) => loadState<Awaited<ReturnType<typeof measureDuplicates>>>(ex, KEY);
