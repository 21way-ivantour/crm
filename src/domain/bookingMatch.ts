/**
 * Бронь без переписки (запис 151): клієнта внесли з таблиці, а його чат живе окремою карткою. Шукаємо чат за телефоном, ПІБ у переписці
 * та іменем із прізвищем (кирилиця ↔ латиниця, @нік). CRM лише підказує «Схоже, це та сама людина»: звʼязує менеджер, одним натисканням.
 * Одного імені без прізвища замало (запис 144). Відхилену пару більше не пропонуємо.
 */
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Executor } from "../db/client";
import { CHAT_HINTS, suggestDuplicate } from "./clients";
import { skeleton, translit } from "./igNick";
import { loadState, saveState } from "./syncState";

/** Однаковий запис різних транслітерацій: «Юлія» = Yuliia = Julia, «Гриценко» = Gritsenko = Hrytsenko. Великі літери - шиплячі, їх не змішуємо */
const plainer = (latin: string) => latin.replace(/x/g, "ks").replace(/kh/g, "h").replace(/g/g, "h").replace(/ph/g, "f").replace(/w/g, "v").replace(/ts|tz/g, "c").replace(/ck/g, "k")
  .replace(/[yj]/g, "i").replace(/i+/g, "i").replace(/i([aeou])/g, "$1").replace(/(.)\1+/g, "$1");
const letters = (s: string) => translit(s).replace(/[^a-z]/g, "");
const soft = (s: string) => plainer(letters(s));
const bones = (s: string) => skeleton(letters(s).replace(/x/g, "ks"));

function distance(a: string, b: string) {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length]!;
}

/** Прізвище звіряємо суворо: Шевченко і Савченко, Козяр і Козир - різні люди, а Шевченко і Shevchenko - одна */
const surnameKey = (s: string) => plainer(letters(s).replace(/shch|sch|sh/g, "S").replace(/zh/g, "Z").replace(/ch/g, "C")).replace(/e/g, "i").replace(/i+/g, "i");
function sameSurname(a: string, b: string) {
  const x = surnameKey(a), y = surnameKey(b);
  return bones(a) === bones(b) && distance(x, y) <= (x.length >= 8 ? 1 : 0);
}

/** Імʼя: «Андрій» = Andrey, «Олена» = Елена, «Ганна» = Anna; «Яна» і «Анна» - різні */
const firstKey = (s: string) => (/^i[aeou]/.test(letters(s).replace(/[yj]/g, "i")) ? "i" : "") + soft(s).replace(/^h(?=ana$)/, "").replace(/^[aeo](?=lena$)/, "");
const closeFirst = (x: string, y: string) => {
  const d = distance(x, y);
  return Math.min(x.length, y.length) < 5 ? d === 0 || (d === 1 && (x.startsWith(y) || y.startsWith(x))) : d <= (Math.min(x.length, y.length) >= 7 ? 2 : 1);
};
/** Скорочені й російські форми імен, якими підписуються в месенджерах */
const SHORT = new Map<string, string[]>();
for (const pair of ("Оля Ольга|Саша Олександра|Саша Олександр|Таня Тетяна|Наташа Наталія|Наталя Наталія|Катя Катерина|Юля Юлія|Настя Анастасія|Маша Марія|Маша Марина|Марійка Марія|Даша Дарʼя|Іра Ірина|Світа Світлана|Света Світлана|"
  + "Люда Людмила|Женя Євгенія|Женя Євген|Вова Володимир|Діма Дмитро|Міша Михайло|Коля Микола|Паша Павло|Віка Вікторія|Аня Анна|Аня Ганна|Ліза Єлизавета|Ксюша Ксенія|Ксюша Оксана|Льоша Олексій|Валя Валентина|Галя Галина|Ваня Іван|Петя Петро|Валік Валентин|Толя Анатолій|Юра Юрій|Вася Василь|Макс Максим|Рома Роман|Влад Владислав|Костя Костянтин|Соня Софія|Христина Крістіна|"
  + "Александр Олександр|Александра Олександра|Алексей Олексій|Владимир Володимир|Николай Микола|Михаил Михайло|Татьяна Тетяна|Екатерина Катерина|Евгений Євген|Евгения Євгенія|Дмитрий Дмитро|Сергей Сергій").split("|")) {
  const [short, full] = pair.split(" ").map(firstKey) as [string, string];
  SHORT.set(short, [...(SHORT.get(short) ?? []), full]);
}
function sameFirst(full: string, written: string) {
  const x = firstKey(full), y = firstKey(written);
  return (bones(full) === bones(written) && closeFirst(x, y)) || (SHORT.get(y) ?? []).some((k) => closeFirst(x, k));
}
const wordsOf = (s: string) => s.split(/[^\p{L}'’ʼ]+/u).filter((w) => w.length >= 3);

/** ПІБ з договору: прізвище першим, далі імʼя і по батькові */
export function parseFullName(name: string): { surname: string; first: string } | null {
  const w = wordsOf(name);
  return w.length >= 2 ? { surname: w[0]!, first: w[1]! } : null;
}

/** 2 - збіглись імʼя і прізвище, 1 - лише прізвище (імені в профілі немає), 0 - інша людина, зокрема родич з тим самим прізвищем */
export function nameMatch(full: { surname: string; first: string }, labels: (string | null | undefined)[]): 0 | 1 | 2 {
  let best: 0 | 1 | 2 = 0;
  const sn = soft(full.surname), fn = soft(full.first);
  if (sn.length < 4) return 0;
  for (const label of labels) {
    if (!label) continue;
    const w = wordsOf(label.replace(/[._\d]+/g, " "));
    const at = w.findIndex((x) => sameSurname(x, full.surname));
    if (at >= 0) {
      const rest = w.filter((_, i) => i !== at);
      if (rest.some((x) => sameFirst(full.first, x))) return 2;
      if (!rest.length) best = 1;
      continue;
    }
    // Злитий нік: olenaivanenko
    const glued = soft(label);
    if (w.length === 1 && sn.length >= 6 && glued.includes(sn)) {
      if (fn.length >= 3 && glued.replace(sn, "").includes(fn)) return 2;
      if (glued.length - sn.length <= 2) best = 1;
    }
  }
  return best;
}

type Lone = { id: string; name: string };
const MAX_PER_CLIENT = 3;
/** Змінились правила пошуку - збільшити, і прохід повториться одразу */
const RULES = 2;

/** Дорослі з бронею або авансом, у яких немає жодної особистої переписки */
async function withoutChat(ex: Executor): Promise<Lone[]> {
  return await ex.execute(sql`select c.id, c.display_name as name from clients c where c.deleted_at is null and c.excluded_at is null
    and (exists (select 1 from bookings b where b.client_id = c.id and b.status not in ('Відміна', 'Дитина') and coalesce(b.role, '') not in ('Син', 'Донька', 'Дитина'))
      or exists (select 1 from deals d where d.client_id = c.id and d.deleted_at is null and d.advance_paid_at is not null))
    and not exists (select 1 from conversations cv where cv.client_id = c.id and cv.kind = 'direct' and cv.merged_into_id is null and cv.external_id not like 'comments:%')
    order by c.id`) as unknown as Lone[];
}

/** Повертає, скільки пар запропоновано. Без force - лише коли змінився список броней без чату або минуло 3 години */
export async function runBookingMatches(ex: Executor, now = new Date(), force = false): Promise<number> {
  const lone = await withoutChat(ex);
  const hash = createHash("sha1").update([RULES, ...lone.map((l) => `${l.id}|${l.name}`)].join("\n")).digest("hex");
  const st = await loadState<{ hash: string; at: string }>(ex, "booking_matches");
  if (!force && st.hash === hash && st.at && +now - +new Date(st.at) < 3 * 3600_000) return 0;
  const pairs: string[] = [];
  if (lone.length) {
    const ids = sql.join(lone.map((l) => sql`${l.id}::uuid`), sql`, `);
    // Чат, у власника якого вже є своя бронь, - це інша людина (наприклад, чоловік, який писав за дружину)
    const free = sql`cl.deleted_at is null and cl.excluded_at is null and not exists (select 1 from bookings b where b.client_id = cl.id)
      and exists (select 1 from conversations cv where cv.client_id = cl.id and cv.kind = 'direct' and cv.merged_into_id is null and cv.external_id not like 'comments:%')`;
    const found = new Map<string, Map<string, { why: string; rank: number }>>();
    const add = (a: string, b: string, why: string, rank: number) => {
      const m = found.get(a) ?? new Map<string, { why: string; rank: number }>();
      if ((m.get(b)?.rank ?? 0) < rank) m.set(b, { why, rank });
      found.set(a, m);
    };
    const phones = await ex.execute(sql`select distinct x.client_id as a, y.client_id as b from client_contacts x join client_contacts y on y.kind = 'phone' and y.value = x.value and y.client_id <> x.client_id
      join clients cl on cl.id = y.client_id where x.kind = 'phone' and x.client_id in (${ids}) and ${free}`) as unknown as { a: string; b: string }[];
    for (const p of phones) add(p.a, p.b, CHAT_HINTS.phone, 4);

    const chats = await ex.execute(sql`select cl.id, array_remove(array_agg(distinct i.display_name) || array_agg(distinct i.username) || array_agg(distinct i.folder_name) || array[cl.display_name], null) as labels
      from clients cl left join channel_identities i on i.client_id = cl.id where ${free} group by cl.id`) as unknown as { id: string; labels: string[] }[];
    const people = lone.map((l) => ({ ...l, full: parseFullName(l.name) })).filter((l) => l.full) as (Lone & { full: { surname: string; first: string } })[];
    // ПІБ, яке клієнт надіслав для договору. Спершу одним виразом відбираємо повідомлення з потрібними прізвищами, далі звіряємо імʼя
    const plain = (v: string) => v.toLowerCase().replace(/[^\p{L}]/gu, "");
    if (people.length) {
      const keys = people.map((p) => ({ id: p.id, surname: plain(p.full.surname), first: plain(p.full.first) }));
      const any = [...new Set(keys.map((k) => k.surname))].join("|");
      const rows = await ex.execute(sql`with t as materialized (
          select m.client_id, translate(lower(m.text), ${"'’ʼ`"}, '') as t from messages m where m.direction = 'in' and m.deleted_at is null and length(m.text) between 7 and 2000)
        select distinct t.client_id as b, t.t as text from t join clients cl on cl.id = t.client_id where t.t ~ ${any} and ${free}`) as unknown as { b: string; text: string }[];
      const named = new Map<string, Set<string>>();
      for (const r of rows) for (const k of keys) {
        if (r.b !== k.id && (r.text.includes(`${k.surname} ${k.first}`) || r.text.includes(`${k.first} ${k.surname}`))) named.set(r.b, (named.get(r.b) ?? new Set()).add(k.id));
      }
      const labels = new Map(chats.map((c) => [c.id, c.labels]));
      for (const [chat, who] of named) {
        // Один чат на кількох: якщо він підписаний прізвищем когось із них - це чат тієї людини; трьом і більше пише колега чи агенція
        const own = [...who].filter((id) => { const f = people.find((p) => p.id === id)!.full; return (labels.get(chat) ?? []).some((l) => wordsOf(l.replace(/[._\d]+/g, " ")).some((w) => sameSurname(w, f.surname))); });
        if (!own.length && who.size > 2) continue;
        for (const id of own.length ? own : who) add(id, chat, CHAT_HINTS.text, 3);
      }
    }

    // Тисячі чатів: кожне слово з імен - у покажчик, щоб звіряти лише схожі прізвища
    const byWord = new Map<string, Set<number>>(), nicks: [number, string][] = [];
    chats.forEach((c, i) => {
      for (const l of c.labels) {
        const w = wordsOf(l.replace(/[._\d]+/g, " "));
        for (const x of w) { const k = bones(x); byWord.set(k, (byWord.get(k) ?? new Set()).add(i)); }
        if (w.length === 1) nicks.push([i, soft(l)]);
      }
    });
    for (const p of people) {
      const weak: string[] = [], sn = soft(p.full.surname);
      const near = new Set([...(byWord.get(bones(p.full.surname)) ?? []), ...(sn.length >= 6 ? nicks.filter(([, n]) => n.includes(sn)).map(([i]) => i) : [])]);
      for (const c of [...near].map((i) => chats[i]!)) {
        const m = nameMatch(p.full, c.labels);
        if (m === 2) add(p.id, c.id, CHAT_HINTS.name, 2);
        else if (m === 1) weak.push(c.id);
      }
      // Саме лише прізвище - підказка, коли така людина одна
      if (weak.length === 1) add(p.id, weak[0]!, CHAT_HINTS.surname, 1);
    }
    for (const [a, m] of found) {
      for (const [b, x] of [...m.entries()].sort((q, w) => w[1].rank - q[1].rank).slice(0, MAX_PER_CLIENT)) { await suggestDuplicate(ex, a, b, x.why); pairs.push([a, b].sort().join("|")); }
    }
  }
  // Підказка, яка більше не підтверджується (чат звʼязали, зʼявилась власна бронь, змінились правила), зникає
  await ex.execute(sql`update duplicate_suggestions set status = 'stale' where status = 'open' and reason in (${sql.join(Object.values(CHAT_HINTS).map((r) => sql`${r}`), sql`, `)})
    ${pairs.length ? sql`and client_a::text || '|' || client_b::text not in (${sql.join(pairs.map((k) => sql`${k}`), sql`, `)})` : sql``}`);
  await saveState(ex, "booking_matches", { hash, at: now.toISOString(), without: lone.length, suggested: pairs.length });
  return pairs.length;
}

export type ChatMatch = { id: string; clientId: string; name: string; avatarUrl: string | null; reason: string; platform: string | null; account: string | null; username: string | null; lastText: string | null; lastAt: string | null };

/** Підказки для картки без переписки: чиї це можуть бути чати */
export async function chatMatches(ex: Executor, clientId: string): Promise<ChatMatch[]> {
  return await ex.execute(sql`select s.id, cl.id as "clientId", cl.display_name as name, cl.avatar_url as "avatarUrl", s.reason, cv.platform, cv.account, cv.username, lm.text as "lastText", cv.at as "lastAt"
    from duplicate_suggestions s join clients cl on cl.id = case when s.client_a = ${clientId} then s.client_b else s.client_a end and cl.deleted_at is null
    join lateral (select a.platform::text as platform, a.name as account, i.username, c.last_message_at as at, c.id from conversations c join channel_accounts a on a.id = c.channel_account_id left join channel_identities i on i.id = c.identity_id
      where c.client_id = cl.id and c.kind = 'direct' and c.merged_into_id is null order by c.last_message_at desc nulls last limit 1) cv on true
    left join lateral (select left(m.text, 160) as text from messages m where m.conversation_id = cv.id and m.deleted_at is null and m.meta->>'dupOf' is null and m.text is not null order by m.sent_at desc limit 1) lm on true
    where s.status = 'open' and (s.client_a = ${clientId} or s.client_b = ${clientId}) order by s.created_at limit 5`) as unknown as ChatMatch[];
}
