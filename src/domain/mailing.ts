/**
 * Розсилки (запис 128): менеджер надсилає той самий текст багатьом людям. Угоду така розсилка не створює - вона зʼявиться,
 * коли людина відповість, з міткою «Розсилка». Контакт і переписка лишаються в CRM.
 *
 * Розсилка = наше повідомлення від 40 символів, яке за останню добу вже отримала інша людина (той самий текст або той самий текст
 * після першого рядка з іменем), а сам адресат нічого не писав останні 7 днів. Відповідь тим самим шаблоном на звернення - не розсилка.
 */
import { sql } from "drizzle-orm";
import type { Executor } from "../db/client";

const MIN_TEXT = 40;
const MIN_BODY = 80;
const WINDOW = sql.raw(`interval '24 hours'`);
const SILENT = sql.raw(`interval '7 days'`);
export const MAILING_REASON = "Розсилка: людина ще не відповіла";

/** Повідомлення m має той самий текст (повністю або без першого рядка з іменем) */
function sameText(text: string) {
  const body = text.includes("\n") ? text.slice(text.indexOf("\n") + 1).trim() : "";
  return body.length >= MIN_BODY
    ? sql`(btrim(m.text) = ${text} or btrim(substring(m.text from position(E'\n' in m.text) + 1)) = ${body})`
    : sql`btrim(m.text) = ${text}`;
}

const noInbound = (client: ReturnType<typeof sql>, at: ReturnType<typeof sql>) => sql`not exists (select 1 from messages i
  where i.client_id = ${client} and i.direction = 'in' and i.sent_at > ${at} - ${SILENT})`;

/** Чи це розсилка. Якщо так - позначає всі її повідомлення за добу і прибирає з воронки угоди, створені нею до розпізнавання */
export async function detectMailing(ex: Executor, input: { clientId: string; text: string | null; at: Date }): Promise<boolean> {
  const text = (input.text ?? "").trim();
  if (text.length < MIN_TEXT) return false;
  const at = sql`${input.at.toISOString()}::timestamptz`;
  // Спершу дешева перевірка: з людиною йде розмова - це звичайна відповідь
  const [talking] = await ex.execute(sql`select 1 from messages i where i.client_id = ${input.clientId} and i.direction = 'in'
    and i.sent_at > ${at} - ${SILENT} limit 1`) as unknown as unknown[];
  if (talking) return false;
  const [hit] = await ex.execute(sql`select 1 from messages m
    where m.sent_at between ${at} - ${WINDOW} and ${at} + ${WINDOW} and m.direction = 'out' and m.client_id is not null and m.client_id <> ${input.clientId}
      and ${sameText(text)} and ${noInbound(sql`m.client_id`, sql`m.sent_at`)}
    limit 1`) as unknown as unknown[];
  if (!hit) return false;
  const marked = await ex.execute(sql`update messages m set meta = coalesce(m.meta, '{}'::jsonb) || '{"mailing": true}'::jsonb
    where m.sent_at between ${at} - ${WINDOW} and ${at} + ${WINDOW} and m.direction = 'out' and m.client_id is not null
      and coalesce(m.meta->>'mailing', '') = '' and ${sameText(text)} and ${noInbound(sql`m.client_id`, sql`m.sent_at`)}
    returning m.client_id, m.sent_at`) as unknown as { client_id: string; sent_at: string }[];
  // Перший адресат отримав угоду до того, як текст повторився: вона йде з воронки (відновлюється у «Видалені угоди»)
  for (const r of marked) {
    await ex.execute(sql`update deals d set deleted_at = now(), delete_reason = ${MAILING_REASON}
      from stages s where s.id = d.stage_id and s.code = 'in_work' and d.client_id = ${r.client_id} and d.inquiry_type = 'outbound' and d.status = 'open'
        and d.deleted_at is null and d.amount_eur is null and d.departure_id is null
        and abs(extract(epoch from d.created_at - ${new Date(r.sent_at).toISOString()}::timestamptz)) < 120
        and not exists (select 1 from messages i where i.client_id = d.client_id and i.direction = 'in' and i.sent_at >= d.created_at)`);
  }
  return true;
}

/** Людина відповіла на розсилку: останні 30 днів їй надсилали розсилку */
export async function repliedToMailing(ex: Executor, clientId: string, at: Date): Promise<boolean> {
  const t = at.toISOString();
  const [r] = await ex.execute(sql`select 1 from messages where client_id = ${clientId} and direction = 'out' and meta->>'mailing' = 'true'
    and sent_at > ${t}::timestamptz - interval '30 days' and sent_at <= ${t}::timestamptz limit 1`) as unknown as unknown[];
  return !!r;
}
