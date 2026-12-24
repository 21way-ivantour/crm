/**
 * Автозвʼязка людей (запис 62): клієнт з таблиці бронювань / Kommo і його переписка з Telegram, Instagram
 * - одна картка, якщо збігається сильний ключ: нік Telegram, нік Instagram або телефон.
 * Імена не використовуються (однакові ПІБ у різних людей). Не склеюємо: двох людей з різними кодами таблиці,
 * дітей (у них телефон батьків), картки «Поза воронкою».
 * Кожне склеювання записується в історію обʼєднань і його можна скасувати в картці клієнта.
 */
import { sql } from "drizzle-orm";
import type { Executor } from "../db/client";
import { SYSTEM } from "./audit";
import { mergeClients, suggestDuplicate } from "./clients";
import { looksLikeName, nickKey } from "./igNick";
import { isPlaceholderName } from "./ingest";

const PHONE = "однаковий телефон";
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
  // Один нік у двох наших акаунтах - дві картки тієї самої людини (запис 141). Архів не беремо: там замість ніка імʼя латиницею
  const nicks = await ex.execute(sql`select distinct least(x.client_id, y.client_id) as a, greatest(x.client_id, y.client_id) as b, ax.platform::text as platform
    from channel_identities x join channel_accounts ax on ax.id = x.channel_account_id
    join channel_identities y on lower(y.username) = lower(x.username) and y.client_id <> x.client_id
    join channel_accounts ay on ay.id = y.channel_account_id and ay.platform = ax.platform
    join clients cx on cx.id = x.client_id join clients cy on cy.id = y.client_id
    where ax.platform in ('telegram', 'instagram') and coalesce(x.username, '') <> '' and cx.deleted_at is null and cy.deleted_at is null
      and x.external_user_id !~ '^(archive|kommo):' and y.external_user_id !~ '^(archive|kommo):'
    limit ${limit}`) as unknown as { a: string; b: string; platform: string }[];
  pairs.push(...nicks.map((r) => ({ a: r.a, b: r.b, why: r.platform === "telegram" ? "однаковий нік Telegram" : "однаковий нік Instagram" })));
  // Телефон з профілю, таблиці, Kommo або внесений менеджером (не випадково згаданий у тексті)
  const phones = await ex.execute(sql`select distinct least(x.client_id, y.client_id) as a, greatest(x.client_id, y.client_id) as b
    from client_contacts x join client_contacts y on y.kind = 'phone' and y.value = x.value and y.client_id <> x.client_id
    join clients cx on cx.id = x.client_id join clients cy on cy.id = y.client_id
    where x.kind = 'phone' and x.origin <> 'text' and y.origin <> 'text' and cx.deleted_at is null and cy.deleted_at is null
    limit ${limit}`) as unknown as { a: string; b: string }[];
  pairs.push(...phones.map((r) => ({ ...r, why: PHONE })));

  let merged = 0, skipped = 0;
  const gone = new Set<string>();
  for (const p of pairs) {
    if (merged >= limit) break;
    if (gone.has(p.a) || gone.has(p.b)) continue;
    const main = await ex.transaction((tx) => tryAutoMerge(tx, p.a, p.b, p.why)).catch(() => null);
    if (main) { gone.add(main === p.a ? p.b : p.a); merged++; } else skipped++;
  }
  return { merged, skipped };
}

export const SAME_ARCHIVE = "та сама переписка в архіві Instagram", SAME_KOMMO = "той самий чат у Kommo і в месенджері";
type Profile = { client_id: string; account: string; platform: string; ext: string; username: string | null; folder: string | null; name: string | null };

/** Профілі месенджерів цих карток: живі й розмови архіву. Тимчасові й заведені за текстами Kommo не рахуються - це не окремий чат */
export async function profilesOf(ex: Executor, clientIds: string[]): Promise<(Profile & { id: string })[]> {
  return await ex.execute(sql`select i.id, i.client_id, i.channel_account_id as account, a.platform::text as platform, i.external_user_id as ext, i.username, i.folder_name as folder, i.display_name as name
    from channel_identities i join channel_accounts a on a.id = i.channel_account_id
    where i.client_id in (${sql.join(clientIds.map((x) => sql`${x}::uuid`), sql`, `)}) and i.external_user_id not like 'kommo:%' and not i.is_provisional`) as unknown as (Profile & { id: string })[];
}

/**
 * Дві різні людини (запис 144): у людини в одному нашому акаунті один чат, тож дві розмови архіву або два живі профілі того самого акаунта
 * належать різним людям. Виняток - той самий справжній нік: людина видалила чат і написала знову.
 */
export function differentPeople(a: Profile[], b: Profile[]): boolean {
  const past = (p: Profile) => p.ext.startsWith("archive:");
  return a.some((x) => b.some((y) => {
    if (x.account !== y.account || past(x) !== past(y) || x.ext === y.ext) return false;
    if (past(x)) return nickKey(x.folder) !== nickKey(y.folder) || looksLikeName(x.folder, x.name) || looksLikeName(y.folder, y.name);
    return x.platform === "telegram" || (!!x.username && !!y.username && x.username.toLowerCase() !== y.username.toLowerCase());
  }));
}

const words = (name: string) => name.toLowerCase().split(/[^\p{L}]+/u).filter((w) => w.length >= 3);
/** Імена не суперечать: спільне слово або в однієї з карток замість імені нік чи телефон */
const sameName = (x: string, y: string) => isPlaceholderName(x) || isPlaceholderName(y) || !words(x).length || !words(y).length || words(x).some((w) => words(y).includes(w));

/**
 * Склеює дві картки однієї людини, якщо це безпечно; повертає головну або null. Не чіпаємо: різні коди таблиці, дітей, «Поза воронкою»
 * і пари, які менеджер уже розʼєднав. Різні контакти Kommo - часто одна людина (Instagram і Telegram там окремо), тому заважають лише
 * збігу за телефоном, коли й імена різні (один номер на двох) - тоді пропонуємо менеджеру.
 */
export async function tryAutoMerge(ex: Executor, a: string, b: string, why: string): Promise<string | null> {
  if (a === b) return a;
  const info = await ex.execute(sql`select c.id, c.created_at, c.display_name as name, c.excluded_at, c.custom_fields->>'sheetClientId' as sheet, c.custom_fields->>'kommoContactId' as kommo,
      (select count(*) from bookings b where b.client_id = c.id)::int as bookings,
      exists (select 1 from deals d where d.client_id = c.id and d.deleted_at is null) as deals,
      exists (select 1 from bookings b where b.client_id = c.id and (b.status = 'Дитина' or b.role in ('Син','Донька','Дитина'))) as child,
      exists (select 1 from client_merges g where g.undone_at is not null and ((g.primary_client_id = ${a} and g.merged_client_id = ${b}) or (g.primary_client_id = ${b} and g.merged_client_id = ${a}))) as undone
    from clients c where c.id in (${a}, ${b}) and c.deleted_at is null`) as unknown as
    { id: string; created_at: string; name: string; excluded_at: string | null; sheet: string | null; kommo: string | null; bookings: number; deals: boolean; child: boolean; undone: boolean }[];
  if (info.length !== 2) return null;
  const [x, y] = info as [typeof info[0], typeof info[0]];
  if (x.undone || x.child || y.child || x.excluded_at || y.excluded_at || (x.sheet && y.sheet && x.sheet !== y.sheet)) return null;
  if (why === SAME_ARCHIVE || why === SAME_KOMMO) {
    // Однакова розсилка в ту саму секунду двом людям - не «та сама переписка»
    const all = await profilesOf(ex, [a, b]);
    if (differentPeople(all.filter((p) => p.client_id === a), all.filter((p) => p.client_id === b))) return null;
  }
  if (why === PHONE && x.kommo && y.kommo && x.kommo !== y.kommo && !sameName(x.name, y.name)) {
    await suggestDuplicate(ex, x.id, y.id, "Однаковий телефон, але імена різні");
    return null;
  }
  // Головна - картка з бронями, кодом таблиці, угодами; інакше старша
  const score = (c: typeof x) => c.bookings * 100 + (c.sheet ? 10 : 0) + (c.deals ? (c.kommo ? 5 : 1) : 0);
  const [main, other] = score(x) !== score(y) ? (score(x) > score(y) ? [x, y] : [y, x]) : (x.created_at <= y.created_at ? [x, y] : [y, x]);
  await mergeClients(ex, SYSTEM, main.id, other.id, `Автозвʼязка: ${why}`);
  return main.id;
}
