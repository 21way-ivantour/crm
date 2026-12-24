/**
 * Різні люди в одній картці (запис 144). Підказка «Те саме імʼя» пропонувала обʼєднати угоду з Kommo з людиною з чату, навіть коли збігалось саме
 * лише імʼя без прізвища. Після масового «Обʼєднати» в одну картку потрапляли різні Олександри і Тетяни, а далі на неї лягали й нові чати.
 * Один раз розділяємо такі картки: кожна людина повертається зі своїм чатом і угодою. Не чіпаємо обʼєднання, які підтверджує сама переписка,
 * і ті, де імʼя з прізвищем збіглось і нічого йому не суперечить. Розділене повторно не склеюється і знову не пропонується.
 * Другий прохід - автозвʼязка за «тією самою перепискою»: однакова розсилка в ту саму секунду двом людям теж виглядала як один чат.
 */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { schema, type Executor } from "../db/client";
import { recordFieldChanges, SYSTEM } from "./audit";
import { differentPeople, profilesOf, SAME_ARCHIVE, SAME_KOMMO } from "./autolink";
import { mergeClients, resolveClientId, undoMerge } from "./clients";
import { markCopies } from "./copies";
import { createDeal, findOpenDeal } from "./deals";
import { PIPELINES } from "./refs";
import { retitle } from "./signals";
import { loadState, saveState } from "./syncState";
import { loadDirections } from "./touchpoints";

const KEY = "namesakes";
const REASON = "Те саме імʼя%";
type Pass = { before?: string; split?: number; done?: boolean };
type State = Pass & { hints?: number; auto?: Pass };
type Merge = { id: string; primary: string; merged: string; now: string; name: string; reason: string; at: string; contacts: number[]; identities: string[]; same_name: number };

/** «Oleksandra», «Олена 🌸» - саме імʼя; «Олена Коваль», «olena.travel» - ні */
export function givenNameOnly(name: string | null | undefined): boolean {
  const words = (name ?? "").normalize("NFKC").replace(/[^\p{L}\p{N}_.'’ʼ-]+/gu, " ").trim().split(" ").filter(Boolean);
  return words.length === 1 && /^[\p{L}'’ʼ-]+$/u.test(words[0]!);
}

const uuids = (ids: string[]) => sql`array[${sql.join(ids.map((x) => sql`${x}::uuid`), sql`, `)}]::uuid[]`;
const KIND = (a: string) => sql.raw(`case when ${a}.external_user_id like 'archive:%' then 'archive' when ${a}.external_user_id like 'kommo:%' then 'kommo' else 'live' end`);

/** Крок розділення: хибні підказки, потім обʼєднання за імʼям, потім автозвʼязка - від останнього до першого. Повертає, скільки переглянуто */
export async function splitNamesakes(ex: Executor, limit = 40): Promise<number> {
  const st = await loadState<State>(ex, KEY);
  if (st.done && st.auto?.done) return 0;
  if (st.hints == null) { await saveState(ex, KEY, { ...st, hints: await closeNameHints(ex) }); return 1; }
  const pass: Pass = (st.done ? st.auto : st) ?? {};
  // Автозвʼязок тисячі - дивимось лише картки, де в одному акаунті більше одного чату
  const scope = !st.done ? sql`g.reason like ${REASON}` : sql`g.reason in (${`Автозвʼязка: ${SAME_ARCHIVE}`}, ${`Автозвʼязка: ${SAME_KOMMO}`}) and exists (
      select 1 from channel_identities i where i.client_id = coalesce(p.merged_into_id, p.id) and i.external_user_id not like 'kommo:%' group by i.channel_account_id, i.external_user_id like 'archive:%' having count(*) > 1)`;
  const rows = await ex.execute(sql`select g.id, g.created_at::text as at from client_merges g join clients p on p.id = g.primary_client_id where g.undone_at is null and ${scope}
    and g.created_at < ${pass.before ?? "infinity"}::timestamptz order by g.created_at desc limit ${limit}`) as unknown as { id: string; at: string }[];
  let split = 0;
  for (const r of rows) {
    // Збій на одній картці не зупиняє решту
    const ok = await ex.transaction((tx) => splitOne(tx, r.id)).catch((e) => { console.error("Різні люди, картку не розділено:", r.id, (e as Error).message); return false; });
    if (ok) split++;
  }
  const next: Pass = { split: (pass.split ?? 0) + split, before: rows.at(-1)?.at ?? pass.before, done: rows.length < limit };
  await saveState(ex, KEY, st.done ? { ...st, auto: next } : { ...st, ...next });
  return rows.length || 1;
}

export const namesakesState = (ex: Executor) => loadState<State>(ex, KEY);

async function splitOne(ex: Executor, id: string): Promise<boolean> {
  const [g] = await ex.execute(sql`select g.id, g.primary_client_id as primary, g.merged_client_id as merged, coalesce(p.merged_into_id, p.id) as now, m.display_name as name, g.reason, g.created_at::text as at,
      array(select jsonb_array_elements_text(coalesce(g.snapshot->'identities', '[]'::jsonb))) as identities,
      (select coalesce(array_agg(distinct x), '{}') from (select v::int as x from jsonb_array_elements_text(coalesce(g.snapshot->'kommoContacts', '[]'::jsonb)) v
        union select (m.custom_fields->>'kommoContactId')::int where m.custom_fields->>'kommoContactId' ~ '^[0-9]{1,9}$') c) as contacts,
      (select count(*) from kommo_contacts k where lower(btrim(k.name)) = lower(btrim(m.display_name)))::int as same_name
    from client_merges g join clients m on m.id = g.merged_client_id join clients p on p.id = g.primary_client_id where g.id = ${id} and g.undone_at is null`) as unknown as Merge[];
  if (!g) return false;
  const profiles = await profilesOf(ex, [g.now]), theirs = profiles.filter((p) => g.identities.includes(p.id));
  const twoChats = differentPeople(theirs, profiles.filter((p) => !g.identities.includes(p.id)));
  const byName = g.reason.startsWith("Те саме імʼя");
  if (!twoChats && !(byName && givenNameOnly(g.name) && g.same_name > 1)) return false;
  // Чати цієї людини за Kommo. Якщо такий чат був у головній картці ще до обʼєднання - це справді одна людина
  const own = sql.join(g.contacts.map((x) => sql`${x}::int`), sql`, `);
  const chats = g.contacts.length ? await ex.execute(sql`select distinct c.id, c.identity_id as identity, c.created_at > ${g.at}::timestamptz as later,
      (select l.id from client_merges l where l.id <> g.id and l.undone_at is null and l.created_at > g.created_at and l.snapshot->'conversations' ? c.id::text order by l.created_at desc limit 1) as came_with
    from client_merges g cross join (
        select k.conversation_id as id from kommo_talks t join kommo_chat_links k on k.chat_id = t.chat_id where t.contact_id in (${own})
        union select o.id from kommo_talks t join conversations o on o.external_id = 'kommo:' || t.chat_id where t.contact_id in (${own})
      ) x join conversations c on c.id = x.id
    where g.id = ${id} and c.kind = 'direct' and c.client_id is not null and c.client_id <> g.merged_client_id and not (g.snapshot->'conversations' ? c.id::text)`) as unknown as { id: string; identity: string | null; later: boolean; came_with: string | null }[] : [];
  if (!twoChats && chats.some((c) => !c.later && !c.came_with)) return false;

  // Картки, які приєднались пізніше через чат саме цієї людини, переходять до неї
  const follow = [...new Set(chats.flatMap((c) => (c.came_with ? [c.came_with] : [])))];
  const moved: { client: string; reason: string }[] = [];
  for (const m of follow.length ? await ex.select().from(schema.clientMerges).where(inArray(schema.clientMerges.id, follow)).orderBy(sql`created_at desc`) : []) {
    await undoMerge(ex, SYSTEM, m.id);
    moved.push({ client: m.mergedClientId, reason: m.reason });
  }
  await undoMerge(ex, SYSTEM, g.id);
  if (g.contacts.length) await ex.update(schema.kommoContactsTable).set({ clientId: g.merged }).where(inArray(schema.kommoContactsTable.contactId, g.contacts));
  await takeChats(ex, g.merged, chats.filter((c) => c.later && !c.came_with));
  for (const m of moved.reverse()) await mergeClients(ex, SYSTEM, g.merged, m.client, m.reason);
  await ex.execute(sql`update duplicate_suggestions set status = 'dismissed' where client_a in (${g.primary}, ${g.merged}) and client_b in (${g.primary}, ${g.merged})`);

  const main = await resolveClientId(ex, g.primary);
  const both = [main, g.merged];
  await forgetMixedFields(ex, both, g.at);
  // Повідомлення однієї людини не може бути копією повідомлення іншої
  await ex.execute(sql`update messages m set meta = m.meta - 'dupOf' from messages k where m.client_id = any (${uuids(both)}) and m.meta->>'dupOf' ~ '^[0-9a-f-]{36}$'
    and k.id = (m.meta->>'dupOf')::uuid and k.client_id is distinct from m.client_id`);
  await markCopies(ex, both);
  await ex.execute(sql`update clients c set last_activity_at = coalesce((select max(sent_at) from messages m where m.client_id = c.id), c.last_activity_at) where c.id = any (${uuids(both)})`);
  for (const c of both) await dealForNews(ex, c, g.at);
  return true;
}

/** Чати, які завели вже після обʼєднання, лягли на спільну картку - повертаємо їх своїй людині */
async function takeChats(ex: Executor, clientId: string, chats: { id: string; identity: string | null }[]) {
  if (!chats.length) return;
  const convs = uuids(chats.map((c) => c.id)), own = chats.flatMap((c) => (c.identity ? [c.identity] : []));
  await ex.execute(sql`update conversations set client_id = ${clientId} where id = any (${convs})`);
  await ex.execute(sql`update attachments a set client_id = ${clientId} from messages m where m.id = a.message_id and m.conversation_id = any (${convs})`);
  await ex.execute(sql`update messages set client_id = ${clientId} where conversation_id = any (${convs})`);
  if (own.length) await ex.update(schema.channelIdentities).set({ clientId }).where(inArray(schema.channelIdentities.id, own));
}

/** Напрямок, заїзд і кількість людей, які CRM за час спільної картки взяла з чужої переписки: повертаємо попереднє, далі їх перечитає signals.ts */
async function forgetMixedFields(ex: Executor, clientIds: string[], since: string) {
  const deals = await ex.select().from(schema.deals).where(and(inArray(schema.deals.clientId, clientIds), isNull(schema.deals.deletedAt), isNull(schema.deals.advancePaidAt)));
  if (!deals.length) return;
  const history = await ex.execute(sql`select entity_id as deal, field, (array_agg(old_value order by id))[1] as old, bool_or(user_id is not null) as by_person from field_history
    where entity = 'deal' and entity_id = any (${uuids(deals.map((d) => d.id))}) and field in ('directionId', 'departureId', 'peopleCount') and created_at > ${since}::timestamptz group by 1, 2`) as unknown as { deal: string; field: "directionId" | "departureId" | "peopleCount"; old: string | number | null; by_person: boolean }[];
  const directions = await loadDirections(ex);
  const nameOf = (id: string | null | undefined) => directions.find((d) => d.id === id)?.name;
  for (const d of deals) {
    const set = Object.fromEntries(history.filter((h) => h.deal === d.id && !h.by_person && h.old !== d[h.field]).map((h) => [h.field, h.old])) as Partial<Pick<typeof d, "directionId" | "departureId" | "peopleCount">>;
    if (!Object.keys(set).length) continue;
    const title = "directionId" in set ? retitle(d.title, nameOf(d.directionId), nameOf(set.directionId) ?? "Звернення") : d.title;
    await ex.update(schema.deals).set({ ...set, title, signalsAt: null }).where(eq(schema.deals.id, d.id));
    await recordFieldChanges(ex, SYSTEM, "deal", d.id, d as Record<string, unknown>, set);
  }
}

/** Людина писала, поки картка була спільною, і нової угоди їй не завели - заводимо */
async function dealForNews(ex: Executor, clientId: string, since: string) {
  if (await findOpenDeal(ex, clientId)) return;
  const [last] = await ex.execute(sql`select min(m.sent_at) as at from messages m join conversations c on c.id = m.conversation_id and c.kind = 'direct'
    where m.client_id = ${clientId} and m.direction = 'in' and m.sent_at > ${since}::timestamptz and m.deleted_at is null and coalesce(m.meta->>'type', '') = ''`) as unknown as { at: string | null }[];
  if (last?.at) await createDeal(ex, SYSTEM, { clientId, pipelineCode: PIPELINES.main, inquiryType: "repeat", isRepeat: true, at: new Date(last.at) });
}

/** Відкриті підказки «Те саме імʼя», де збіглось лише імʼя без прізвища або в кожної картки вже є свій чат у тому самому акаунті */
async function closeNameHints(ex: Executor): Promise<number> {
  const rows = await ex.execute(sql`select s.id, a.display_name as a, b.display_name as b,
      exists (select 1 from channel_identities x join channel_identities y on y.channel_account_id = x.channel_account_id and y.client_id = s.client_b and ${KIND("y")} = ${KIND("x")} where x.client_id = s.client_a and x.external_user_id not like 'kommo:%') as two_chats
    from duplicate_suggestions s join clients a on a.id = s.client_a join clients b on b.id = s.client_b where s.status = 'open' and s.reason like ${REASON}`) as unknown as { id: string; a: string; b: string; two_chats: boolean }[];
  const wrong = rows.filter((r) => r.two_chats || givenNameOnly(r.a) || givenNameOnly(r.b)).map((r) => r.id);
  if (wrong.length) await ex.update(schema.duplicateSuggestions).set({ status: "dismissed" }).where(inArray(schema.duplicateSuggestions.id, wrong));
  return wrong.length;
}
