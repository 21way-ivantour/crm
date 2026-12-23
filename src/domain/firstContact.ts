/**
 * Перше звернення чи знайома людина (запис 129). «Органіка» і «Менеджер написав першим» - лише для тих, з ким компанія раніше
 * не спілкувалась. Якщо за 30+ днів до угоди вже була переписка (будь-який канал чи архів Instagram), угода в Kommo або CRM,
 * чи людині йшла розсилка (розсилки надсилають лише своїм контактам) - це «Повторне».
 */
import { sql } from "drizzle-orm";
import type { Executor } from "../db/client";

const PAST = sql.raw(`interval '30 days'`);

/** Виправляє тип угод клієнта (або всіх); повертає, скільки змінено */
export async function fixFirstContact(ex: Executor, clientId?: string): Promise<number> {
  const rows = await ex.execute(sql`with fixed as (
      update deals d set inquiry_type = 'repeat', is_repeat = true
      where d.inquiry_type in ('outbound', 'organic') and d.deleted_at is null ${clientId ? sql`and d.client_id = ${clientId}` : sql``}
        and (exists (select 1 from messages m where m.client_id = d.client_id and m.sent_at < d.created_at - ${PAST})
          or exists (select 1 from messages m where m.client_id = d.client_id and m.direction = 'out' and m.meta->>'mailing' = 'true'
            and m.sent_at > d.created_at - ${PAST} and m.sent_at < d.created_at + interval '2 minutes')
          or exists (select 1 from kommo_contacts k join kommo_leads l on l.contact_id = k.contact_id where k.client_id = d.client_id and l.created_at < d.created_at - ${PAST})
          or exists (select 1 from deals p where p.client_id = d.client_id and p.id <> d.id and p.deleted_at is null and p.created_at < d.created_at - ${PAST}))
      returning d.id
    ), tp as (
      update touchpoints t set inquiry_type = 'repeat' from fixed f where t.deal_id = f.id and t.inquiry_type in ('outbound', 'organic') returning t.id
    ), untag as (
      delete from deal_tags dt using fixed f, tags t where dt.deal_id = f.id and t.id = dt.tag_id and t.code in ('outbound', 'organic') returning dt.deal_id
    ), tag as (
      insert into deal_tags (deal_id, tag_id) select f.id, t.id from fixed f join tags t on t.code = 'repeat' on conflict do nothing returning deal_id
    )
    select id from fixed`) as unknown as { id: string }[];
  return rows.length;
}
