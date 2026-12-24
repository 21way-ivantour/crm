/**
 * Розмови, злиті в одну, поки картка двох людей була спільною (запис 144). Після розʼєднання карток переписка однієї людини лишалась у чаті
 * іншої, і нові повідомлення йшли туди ж. Повертаємо кожному його розмову: спершу те, про що памʼятаємо, звідки воно (meta.fromConv, архів
 * Instagram), решту чат забирає сам, коли джерело (Kommo, Zernio, Unipile) віддає його історію ще раз, - takeBack().
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { schema, type Executor } from "../db/client";
import { markCopies } from "./copies";

type Folded = { id: string; ext: string; client_id: string; identity: string | null; keep: string; keep_client: string; keep_identity: string | null };
type Conv = typeof schema.conversations.$inferSelect;
const uuids = (ids: string[]) => sql`array[${sql.join(ids.map((x) => sql`${x}::uuid`), sql`, `)}]::uuid[]`;

/** Розмови, чиї повідомлення лежать у розмові іншої картки. Без clientIds - по всій базі */
async function foldedElsewhere(ex: Executor, clientIds: string[] | null, limit: number) {
  return await ex.execute(sql`with recursive up as (
      select c.id, c.merged_into_id as root, 1 as depth from conversations c where c.merged_into_id is not null and c.kind = 'direct' and c.client_id is not null ${clientIds ? sql`and c.client_id = any (${uuids(clientIds)})` : sql``}
      union all select u.id, k.merged_into_id, u.depth + 1 from up u join conversations k on k.id = u.root where k.merged_into_id is not null and u.depth < 10
    ), top as (select distinct on (id) id, root from up order by id, depth desc)
    select c.id, c.external_id as ext, c.client_id, c.identity_id as identity, k.id as keep, k.client_id as keep_client, k.identity_id as keep_identity
    from top join conversations c on c.id = top.id join conversations k on k.id = top.root where k.client_id is not null and k.client_id <> c.client_id order by c.created_at, c.id limit ${limit}`) as unknown as Folded[];
}

/** Повертає картки, яких це торкнулось */
export async function unfoldChats(ex: Executor, clientIds: string[] | null, limit = 200): Promise<string[]> {
  const rows = clientIds?.length === 0 ? [] : await foldedElsewhere(ex, clientIds, limit);
  if (!rows.length) return [];
  const touched = new Set<string>();
  for (const c of rows) {
    touched.add(c.client_id); touched.add(c.keep_client);
    // Другий ID того самого чату (запис 128): профіль один, тож і картка одна
    if (c.identity && c.identity === c.keep_identity) {
      const idn = await ex.query.channelIdentities.findFirst({ where: eq(schema.channelIdentities.id, c.identity) });
      await ex.update(schema.conversations).set({ clientId: idn!.clientId }).where(inArray(schema.conversations.id, [c.id, c.keep]));
      for (const id of [c.id, c.keep]) await ownMessages(ex, id, idn!.clientId);
      continue;
    }
    const archive = c.ext.startsWith("archive:"), kommo = c.ext.startsWith("kommo:");
    await ex.execute(sql`update messages m set conversation_id = ${c.id}, meta = m.meta - 'dupOf' - 'fromConv' where m.conversation_id = ${c.keep}
      and (m.meta->>'fromConv' = ${c.id}::text ${archive ? sql`or starts_with(m.external_id, ${`${c.ext}:`})` : sql``})
      and not exists (select 1 from messages k where k.conversation_id = ${c.id} and k.external_id = m.external_id)`);
    await ex.execute(sql`update messages set meta = meta - 'dupOf' where conversation_id = ${c.id} and meta ? 'dupOf'`);
    await ownMessages(ex, c.id, c.client_id);
    await ex.execute(sql`update notes set conversation_id = ${c.id} where conversation_id = ${c.keep} and client_id = ${c.client_id}`);
    // Архів уже весь у базі; живий чат і чат Kommo перечитуємо з джерела
    await ex.update(schema.conversations).set({ mergedIntoId: null, ...(archive ? {} : { unfoldedFromId: c.keep }), ...(archive || kommo ? {} : { historySyncedAt: null, historyAttempts: 0 }) }).where(eq(schema.conversations.id, c.id));
    await ex.execute(sql`delete from kommo_chat_links l where l.conversation_id = ${c.keep} and exists (select 1 from kommo_chat_links o where o.chat_id = l.chat_id and o.conversation_id = ${c.id})`);
    if (kommo) await ex.update(schema.kommoTalks).set({ historyAt: null }).where(eq(schema.kommoTalks.chatId, c.ext.slice("kommo:".length)));
    for (const id of [c.id, c.keep]) {
      await ex.execute(sql`update conversations c set last_message_at = m.last, last_inbound_at = m.li, last_outbound_at = m.lo
        from (select max(sent_at) as last, max(sent_at) filter (where direction = 'in') as li, max(sent_at) filter (where direction = 'out') as lo from messages where conversation_id = ${id}) m where c.id = ${id}`);
    }
  }
  const ids = [...touched];
  await separateCopies(ex, ids);
  return ids;
}

async function ownMessages(ex: Executor, convId: string, clientId: string) {
  await ex.execute(sql`update messages set client_id = ${clientId} where conversation_id = ${convId} and client_id is distinct from ${clientId}::uuid`);
  await ex.execute(sql`update attachments a set client_id = ${clientId} from messages m where m.id = a.message_id and m.conversation_id = ${convId} and a.client_id is distinct from ${clientId}::uuid`);
}

/** Повідомлення однієї людини не може бути копією повідомлення іншої: такі позначки знімаємо, а копії шукаємо заново в межах картки */
export async function separateCopies(ex: Executor, clientIds: string[]) {
  const ids = uuids(clientIds);
  await ex.execute(sql`update messages m set meta = m.meta - 'dupOf' from messages k where m.client_id = any (${ids}) and m.meta->>'dupOf' ~ '^[0-9a-f-]{36}$'
    and k.id = (m.meta->>'dupOf')::uuid and k.client_id is distinct from m.client_id`);
  await markCopies(ex, clientIds);
  await ex.execute(sql`update clients c set last_activity_at = coalesce((select max(sent_at) from messages m where m.client_id = c.id), c.last_activity_at) where c.id = any (${ids})`);
}

/** Джерело ще раз віддало повідомлення розʼєднаного чату: якщо воно лишилось у чужій розмові, забираємо його звідти разом з файлами */
export async function takeBack(ex: Executor, conv: Pick<Conv, "id" | "clientId">, from: string, externalId: string) {
  const rows = await ex.execute(sql`update messages m set conversation_id = ${conv.id}, client_id = ${conv.clientId}, meta = m.meta - 'dupOf' - 'fromConv' where m.conversation_id = ${from}
    and ${externalId} in (m.external_id, m.meta->>'platformMessageId') and not exists (select 1 from messages k where k.conversation_id = ${conv.id} and k.external_id = m.external_id)
    returning m.id, m.external_id as ext, m.direction, m.sent_at as at`) as unknown as { id: string; ext: string; direction: "in" | "out"; at: string }[];
  for (const r of rows) {
    await ex.update(schema.attachments).set({ clientId: conv.clientId }).where(eq(schema.attachments.messageId, r.id));
    await ex.update(schema.outboundMessages).set({ conversationId: conv.id }).where(and(eq(schema.outboundMessages.conversationId, from), eq(schema.outboundMessages.externalId, r.ext)));
    await ex.execute(sql`update messages set meta = meta - 'dupOf' where conversation_id = ${from} and meta->>'dupOf' = ${r.id}::text`);
    const at = sql`${r.at}::timestamptz`;
    await ex.execute(sql`update conversations set last_message_at = greatest(last_message_at, ${at}), ${sql.raw(r.direction === "in" ? "last_inbound_at" : "last_outbound_at")} = greatest(${sql.raw(r.direction === "in" ? "last_inbound_at" : "last_outbound_at")}, ${at}) where id = ${conv.id}`);
  }
}
