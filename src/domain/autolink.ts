/**
 * Автозвʼязка людей (запис 62): клієнт з таблиці бронювань / Kommo і його переписка з Telegram, Instagram
 * - одна картка, якщо збігається сильний ключ: нік Telegram, нік Instagram або телефон.
 * Імена не використовуються (однакові ПІБ у різних людей). Не склеюємо: двох людей з різними кодами таблиці
 * або різними контактами Kommo, дітей (у них телефон батьків), картки «Поза воронкою».
 * Кожне склеювання записується в історію обʼєднань і його можна скасувати в картці клієнта.
 */
import { sql } from "drizzle-orm";
import type { Executor } from "../db/client";
import { SYSTEM } from "./audit";
import { mergeClients } from "./clients";

type Pair = { a: string; b: string; why: string };

export async function autoLinkClients(ex: Executor, limit = 200) {
  const pairs: Pair[] = [];
  // Нік месенджера, записаний у картці (таблиця, Kommo, менеджер) ↔ профіль, з якого прийшла переписка
  for (const platform of ["telegram", "instagram"] as const) {
    const rows = await ex.execute(sql`select distinct c.id as a, i.client_id as b
      from clients c
      join channel_identities i on lower(i.username) = lower(regexp_replace(regexp_replace(c.custom_fields->>${platform}, '^.*/', ''), '^@', ''))
      join channel_accounts acc on acc.id = i.channel_account_id and acc.platform = ${platform}
      join clients c2 on c2.id = i.client_id
      where c.deleted_at is null and c2.deleted_at is null and c.id <> i.client_id
        and coalesce(c.custom_fields->>${platform}, '') <> '' and i.username is not null
      limit ${limit}`) as unknown as { a: string; b: string }[];
    pairs.push(...rows.map((r) => ({ ...r, why: platform === "telegram" ? "однаковий нік Telegram" : "однаковий нік Instagram" })));
  }
  // Телефон з профілю, таблиці, Kommo або внесений менеджером (не випадково згаданий у тексті)
  const phones = await ex.execute(sql`select distinct least(x.client_id, y.client_id) as a, greatest(x.client_id, y.client_id) as b
    from client_contacts x join client_contacts y on y.kind = 'phone' and y.value = x.value and y.client_id <> x.client_id
    join clients cx on cx.id = x.client_id join clients cy on cy.id = y.client_id
    where x.kind = 'phone' and x.origin <> 'text' and y.origin <> 'text' and cx.deleted_at is null and cy.deleted_at is null
    limit ${limit}`) as unknown as { a: string; b: string }[];
  pairs.push(...phones.map((r) => ({ ...r, why: "однаковий телефон" })));

  let merged = 0, skipped = 0;
  const gone = new Set<string>();
  for (const p of pairs) {
    if (merged >= limit) break;
    if (gone.has(p.a) || gone.has(p.b)) continue;
    const info = await ex.execute(sql`select c.id, c.created_at, c.excluded_at, c.custom_fields->>'sheetClientId' as sheet, c.custom_fields->>'kommoContactId' as kommo,
        (select count(*) from bookings b where b.client_id = c.id)::int as bookings,
        exists (select 1 from bookings b where b.client_id = c.id and (b.status = 'Дитина' or b.role in ('Син','Донька','Дитина'))) as child
      from clients c where c.id in (${p.a}, ${p.b}) and c.deleted_at is null`) as unknown as
      { id: string; created_at: string; excluded_at: string | null; sheet: string | null; kommo: string | null; bookings: number; child: boolean }[];
    if (info.length !== 2) continue;
    const [x, y] = info as [typeof info[0], typeof info[0]];
    const conflict = (x.sheet && y.sheet && x.sheet !== y.sheet) || (x.kommo && y.kommo && x.kommo !== y.kommo) || x.child || y.child || x.excluded_at || y.excluded_at;
    if (conflict) { skipped++; continue; }
    // Головна - картка з бронями, кодом таблиці або Kommo; інакше старша
    const score = (c: typeof x) => c.bookings * 100 + (c.sheet ? 10 : 0) + (c.kommo ? 5 : 0);
    const [main, other] = score(x) !== score(y) ? (score(x) > score(y) ? [x, y] : [y, x]) : (x.created_at <= y.created_at ? [x, y] : [y, x]);
    try {
      await ex.transaction(async (tx) => { await mergeClients(tx, SYSTEM, main.id, other.id, `Автозвʼязка: ${p.why}`); });
      gone.add(other.id); merged++;
    } catch { skipped++; }
  }
  return { merged, skipped };
}
