/**
 * Перше звернення чи знайома людина (запис 129). «Органіка» і «Менеджер написав першим» - лише для тих, з ким компанія раніше
 * не спілкувалась. Якщо за 30+ днів до угоди вже була переписка (будь-який канал чи архів Instagram), угода в Kommo або CRM,
 * чи людині йшла розсилка (розсилки надсилають лише своїм контактам) - це «Повторне».
 *
 * Новий підписник (запис 130): вітання йому шле бот Kommo, а не менеджер. Угода Kommo має мітку «Subscribe_…» - тоді тип «Підписка»,
 * а сама угода чекає на етапі «Підписався», доки людина чи менеджер не напише.
 */
import { sql } from "drizzle-orm";
import type { Executor } from "../db/client";
import { SYSTEM } from "./audit";
import { moveDeal } from "./deals";
import { PIPELINES, STAGE, stageId } from "./refs";

const PAST = sql.raw(`interval '30 days'`);
/** Угода Kommo l зʼявилась через підписку на Instagram */
export const SUBSCRIBED = sql.raw(`exists (select 1 from jsonb_array_elements_text(l.tags) t where t ilike 'subscribe%')`);
/** Вітання бота йде за хвилину після підписки; угоду в CRM створює саме воно */
const BY_WELCOME = sql`exists (select 1 from kommo_contacts k join kommo_leads l on l.contact_id = k.contact_id where k.client_id = d.client_id and ${SUBSCRIBED}
  and d.created_at between l.created_at - interval '1 minute' and l.created_at + interval '15 minutes')`;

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
  return rows.length + await fixSubscribers(ex, clientId);
}

async function fixSubscribers(ex: Executor, clientId?: string): Promise<number> {
  const one = clientId ? sql`and d.client_id = ${clientId}` : sql``;
  const typed = await ex.execute(sql`with fixed as (
      update deals d set inquiry_type = 'subscription' where d.inquiry_type = 'outbound' and d.deleted_at is null ${one} and ${BY_WELCOME} returning d.id
    ), tp as (
      update touchpoints t set inquiry_type = 'subscription' from fixed f where t.deal_id = f.id and t.inquiry_type = 'outbound' returning t.id
    ), untag as (
      delete from deal_tags dt using fixed f, tags t where dt.deal_id = f.id and t.id = dt.tag_id and t.code = 'outbound' returning dt.deal_id
    ), tag as (
      insert into deal_tags (deal_id, tag_id) select f.id, t.id from fixed f join tags t on t.code = 'subscription' on conflict do nothing returning deal_id
    )
    select id from fixed`) as unknown as { id: string }[];
  // «В роботі» угода лише через вітання бота: менеджер її не чіпав і нічого не писав, людина мовчить
  const waiting = await ex.execute(sql`select d.id from deals d join stages s on s.id = d.stage_id and s.code = ${STAGE.inWork}
    where d.inquiry_type in ('subscription', 'repeat') and d.status = 'open' and d.deleted_at is null and d.responsible_user_id is null ${one} and ${BY_WELCOME}
      and (select count(*) from deal_stage_history h where h.deal_id = d.id) = 1
      and not exists (select 1 from messages m where m.client_id = d.client_id and m.sent_at > d.created_at - interval '1 minute' and coalesce(m.meta->>'mailing', '') <> 'true'
        and (m.direction = 'in' or m.sent_at > d.created_at + interval '15 minutes'))`) as unknown as { id: string }[];
  const to = waiting.length ? await stageId(ex, PIPELINES.main, STAGE.subscribed) : null;
  for (const w of waiting) await moveDeal(ex, SYSTEM, w.id, to!, { reason: "kommo_subscription" });
  return typed.length;
}
