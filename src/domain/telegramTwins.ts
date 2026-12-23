/**
 * Instagram і Telegram однієї людини (запис 134). Перехід видно за часом: в Instagram пишуть «написала вам у Telegram», і в ті ж пів години
 * починається нова розмова в Telegram. CRM лише підказує менеджеру «Схоже, це та сама людина» - обʼєднує він сам, кнопкою в угоді.
 * Пару, яку менеджер відхилив, більше не пропонуємо.
 */
import { sql } from "drizzle-orm";
import type { Executor } from "../db/client";
import { TZ } from "../lib/kyiv";
import { suggestDuplicate } from "./clients";
import { loadState, saveState } from "./syncState";

const WINDOW_MIN = 30;
/** Якщо в ці пів години про Telegram писали з кількома людьми - пропонуємо найближчих за часом */
const MAX_PAIRS = 3;
const MENTION = "телеграм|телегр[аі]м|telegram|(^|[^[:alpha:]])тг($|[^[:alpha:]])|t\\.me/";
const NAME: Record<string, string> = { instagram: "Instagram", messenger: "Facebook", whatsapp: "WhatsApp" };

export async function runTelegramTwins(ex: Executor, now = new Date()): Promise<number> {
  const st = await loadState<{ passed?: boolean }>(ex, "telegram_twins");
  // Перший прохід - по всій історії, далі - лише розмови, що почались за останню добу
  const since = st.passed ? new Date(+now - 86400_000).toISOString() : "2000-01-01T00:00:00Z";
  const rows = await ex.execute(sql`
    with tg as (
      select cv.client_id, f.at from conversations cv join channel_accounts ca on ca.id = cv.channel_account_id and ca.platform = 'telegram'
        join clients c on c.id = cv.client_id and c.deleted_at is null and c.excluded_at is null
        cross join lateral (select min(m.sent_at) as at from messages m where m.conversation_id = cv.id and m.deleted_at is null) f
        where cv.kind = 'direct' and cv.merged_into_id is null and f.at >= ${since}::timestamptz
    ), near as (
      select tg.client_id as a, m.client_id as b, tg.at, ca.platform::text as platform, min(abs(extract(epoch from m.sent_at - tg.at))) as gap
        from tg join messages m on m.sent_at between tg.at - ${WINDOW_MIN}::int * interval '1 minute' and tg.at + ${WINDOW_MIN}::int * interval '1 minute'
          and m.client_id <> tg.client_id and m.text ~* ${MENTION} and m.deleted_at is null and (m.meta->>'dupOf') is null and coalesce(m.meta->>'mailing', '') <> 'true'
        join conversations cv on cv.id = m.conversation_id and cv.kind = 'direct' join channel_accounts ca on ca.id = cv.channel_account_id and ca.platform in ('instagram', 'messenger', 'whatsapp')
        join clients c on c.id = m.client_id and c.deleted_at is null and c.excluded_at is null
        -- Ця людина вже має свій Telegram - це інший чат
        where not exists (select 1 from conversations o join channel_accounts oa on oa.id = o.channel_account_id and oa.platform = 'telegram' where o.client_id = m.client_id and o.kind = 'direct')
        group by 1, 2, 3, 4
    )
    select * from (select near.*, row_number() over (partition by a order by gap) as rn from near) x where rn <= ${MAX_PAIRS}`) as unknown as { a: string; b: string; at: string; platform: string }[];
  for (const r of rows) {
    const at = new Date(r.at).toLocaleString("uk-UA", { timeZone: TZ, day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
    await suggestDuplicate(ex, r.a, r.b, `В ${NAME[r.platform] ?? r.platform} домовились про Telegram, і тоді ж почалась ця розмова: ${at}`);
  }
  if (!st.passed) await saveState(ex, "telegram_twins", { passed: true });
  return rows.length;
}
