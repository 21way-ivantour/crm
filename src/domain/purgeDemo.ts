/**
 * Видалення демо-записів із ТЕСТОВОЇ копії (прохання власника 11.12): усе, що повʼязане з демо-акаунтами
 * (ID акаунта починається з «demo-»). Справжні переписки з Instagram/Telegram не зачіпаються:
 * клієнт видаляється, лише якщо в нього немає жодного справжнього каналу.
 * Викликається з scripts/seed.ts лише для адреси test-… ; у робочій копії не запускається.
 */
import { sql } from "drizzle-orm";
import type { Executor } from "../db/client";

export async function purgeDemo(ex: Executor) {
  const accs = (await ex.execute(sql`select id from channel_accounts where external_id like 'demo-%'`)) as unknown as { id: string }[];
  if (!accs.length) return { clients: 0, accounts: 0 };
  await ex.execute(sql`create temp table if not exists _demo_clients (id uuid primary key) on commit drop`);
  await ex.execute(sql`truncate _demo_clients`);
  // Клієнти лише з демо-каналами + картки, злиті в них
  await ex.execute(sql`insert into _demo_clients
    select distinct ci.client_id from channel_identities ci join channel_accounts ca on ca.id = ci.channel_account_id
    where ca.external_id like 'demo-%'
      and not exists (select 1 from channel_identities c2 join channel_accounts a2 on a2.id = c2.channel_account_id
                      where c2.client_id = ci.client_id and a2.external_id not like 'demo-%')
    on conflict do nothing`);
  await ex.execute(sql`insert into _demo_clients select c.id from clients c where c.merged_into_id in (select id from _demo_clients) on conflict do nothing`);
  await ex.execute(sql`insert into _demo_clients select m.merged_client_id from client_merges m where m.primary_client_id in (select id from _demo_clients) on conflict do nothing`);
  // Безпека: якщо клієнт має справжні повідомлення в недемо-розмовах - не чіпаємо
  await ex.execute(sql`delete from _demo_clients d where exists (select 1 from conversations cv join channel_accounts ca on ca.id = cv.channel_account_id
    where cv.client_id = d.id and ca.external_id not like 'demo-%')`);

  const demoConvs = sql`(select cv.id from conversations cv join channel_accounts ca on ca.id = cv.channel_account_id where ca.external_id like 'demo-%')`;
  const demoDeals = sql`(select id from deals where client_id in (select id from _demo_clients))`;
  await ex.execute(sql`delete from attachments where message_id in (select id from messages where conversation_id in ${demoConvs}) or client_id in (select id from _demo_clients)`);
  await ex.execute(sql`delete from messages where conversation_id in ${demoConvs} or client_id in (select id from _demo_clients)`);
  await ex.execute(sql`delete from outbound_messages where conversation_id in ${demoConvs}`);
  await ex.execute(sql`delete from notes where client_id in (select id from _demo_clients) or deal_id in ${demoDeals} or conversation_id in ${demoConvs}`);
  await ex.execute(sql`delete from conversations where id in ${demoConvs} or client_id in (select id from _demo_clients)`);
  await ex.execute(sql`delete from tasks where client_id in (select id from _demo_clients) or deal_id in ${demoDeals}`);
  await ex.execute(sql`delete from deal_tags where deal_id in ${demoDeals}`);
  await ex.execute(sql`delete from deal_stage_history where deal_id in ${demoDeals}`);
  await ex.execute(sql`delete from field_history where (entity = 'deal' and entity_id::text in (select id::text from deals where client_id in (select id from _demo_clients))) or (entity = 'client' and entity_id::text in (select id::text from _demo_clients))`);
  await ex.execute(sql`update deals set first_touchpoint_id = null, last_touchpoint_id = null where id in ${demoDeals}`);
  await ex.execute(sql`delete from touchpoints where client_id in (select id from _demo_clients) or deal_id in ${demoDeals}
    or channel_account_id in (select id from channel_accounts where external_id like 'demo-%')`);
  await ex.execute(sql`delete from presence where client_id in (select id from _demo_clients) or deal_id in ${demoDeals}`);
  await ex.execute(sql`delete from deals where client_id in (select id from _demo_clients)`);
  await ex.execute(sql`delete from client_tags where client_id in (select id from _demo_clients)`);
  await ex.execute(sql`delete from client_contacts where client_id in (select id from _demo_clients)`);
  await ex.execute(sql`delete from duplicate_suggestions where client_a in (select id from _demo_clients) or client_b in (select id from _demo_clients)`);
  await ex.execute(sql`delete from client_merges where primary_client_id in (select id from _demo_clients) or merged_client_id in (select id from _demo_clients)`);
  await ex.execute(sql`delete from channel_identities where client_id in (select id from _demo_clients)
    or channel_account_id in (select id from channel_accounts where external_id like 'demo-%')`);
  await ex.execute(sql`update clients set merged_into_id = null where merged_into_id in (select id from _demo_clients) and id not in (select id from _demo_clients)`);
  const n = (await ex.execute(sql`delete from clients where id in (select id from _demo_clients) returning id`)) as unknown as unknown[];
  await ex.execute(sql`delete from inbound_events where payload::text like '%"demo-%'`);
  await ex.execute(sql`delete from channel_accounts where external_id like 'demo-%'`);
  return { clients: n.length, accounts: accs.length };
}
