/**
 * Копії того самого повідомлення з трьох джерел (запис 141): живе (Zernio, Unipile), архів Instagram і тексти з Kommo.
 * Живе головне, далі архів, далі Kommo: там час до секунди, замість пересланого допису - заглушка, а змінене повідомлення лишається
 * зі старим текстом. Коментар під дописом Kommo теж віддає як повідомлення в чаті.
 * Пара - одна людина, один акаунт, один бік і майже той самий час; одне повідомлення закриває лише одну копію з кожного джерела.
 */
import { sql } from "drizzle-orm";
import type { Executor } from "../db/client";

/** Чим більше число, тим слабше джерело */
export const LIVE = 0, ARCHIVE = 1, KOMMO = 2;
export type Copy = { id: string; at: number; rank: number; text: string | null; files: number; comment: boolean; dupOf?: string | null };

/** Що пишуть Kommo й архів замість фото, пересланого допису чи історії */
const STUB = /^(the message could not be displayed due to api restrictions|.{0,80}\s(надсилає|надіслали|надіслав|надіслала)\s+вкладення|.{0,80}\ssent an attachment)\.?$/i;
/** Службові рядки архіву поруч зі справжнім повідомленням */
const SERVICE = /^(you messaged .{1,80} because they followed your account|ви надіслали приватну відповідь на коментар .{0,80})\.?$/i;
export const isStub = (text: string | null | undefined) => STUB.test((text ?? "").trim());

const plain = (t: string | null) => {
  const s = (t ?? "").replace(/\s+/g, " ").trim().toLowerCase();
  if (isStub(s)) return "";
  // Емодзі й розділові знаки Kommo інколи губить; повідомлення з самих емодзі порівнюємо як є
  return s.replace(/[^\p{L}\p{N}]+/gu, " ").trim() || s;
};

/** Той самий текст після правки: коротший увесь у довшому або збігається більшість слів */
function edited(a: string, b: string) {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length >= 10 && long.includes(short)) return true;
  const x = new Set(short.split(" ")), y = new Set(long.split(" "));
  const n = Math.min(x.size, y.size);
  return n >= 3 && [...x].filter((w) => y.has(w)).length >= n * 0.6;
}

/** Наскільки певна пара: 0 - той самий текст, 1 - файл без тексту, 2 - змінений текст; null - різні повідомлення */
function pairKind(weak: Copy, strong: Copy, a = plain(weak.text), b = plain(strong.text)): number | null {
  const dt = Math.abs(weak.at - strong.at);
  if (a && a === b) return dt <= (strong.comment ? 10_000 : 5_000) ? 0 : null;
  if (strong.comment || dt > 1_500) return null;
  if (!a) return !b || strong.files > 0 ? 1 : null;
  return b && edited(a, b) ? 2 : null;
}

/** Пари «копія - основне» серед повідомлень однієї людини в одному акаунті в один бік */
export function matchCopies(rows: Copy[]): Map<string, string> {
  const out = new Map<string, string>();
  const text = new Map(rows.map((r) => [r.id, plain(r.text)]));
  const used = new Map<string, number>();
  const key = (id: string, rank: number) => `${id}:${rank}`;
  const take = (keep: string, rank: number) => used.set(key(keep, rank), (used.get(key(keep, rank)) ?? 0) + 1);
  for (const r of rows) if (r.dupOf) take(r.dupOf, r.rank);
  const free = rows.filter((r) => !r.dupOf).sort((a, b) => a.at - b.at);

  for (const [weak, strong] of [[KOMMO, LIVE], [ARCHIVE, LIVE], [KOMMO, ARCHIVE]] as const) {
    const pairs: { w: Copy; s: Copy; kind: number; dt: number }[] = [];
    const strongs = free.filter((r) => r.rank === strong);
    let from = 0;
    for (const w of free.filter((r) => r.rank === weak && !out.has(r.id))) {
      while (from < strongs.length && strongs[from]!.at < w.at - 10_000) from++;
      for (let i = from; i < strongs.length && strongs[i]!.at <= w.at + 10_000; i++) {
        const s = strongs[i]!;
        const kind = pairKind(w, s, text.get(w.id), text.get(s.id));
        if (kind !== null) pairs.push({ w, s, kind, dt: Math.abs(w.at - s.at) });
      }
    }
    for (const p of pairs.sort((a, b) => a.kind - b.kind || a.dt - b.dt)) {
      const keep = out.get(p.s.id) ?? p.s.id;
      // Альбом: одне повідомлення з кількома фото - кілька окремих фото в іншому джерелі
      if (out.has(p.w.id) || (used.get(key(keep, weak)) ?? 0) >= (p.kind === 1 ? Math.max(1, p.s.files) : 1)) continue;
      out.set(p.w.id, keep);
      take(keep, weak);
    }
  }
  const last = new Map<string, Copy>();
  for (const r of free) {
    if (out.has(r.id)) continue;
    // Одне джерело двічі віддало той самий текст
    const t = text.get(r.id)!, k = `${r.rank}:${r.comment}:${t}`, prev = last.get(k);
    if (t && prev && r.at - prev.at <= (r.rank === LIVE ? 50 : 1_000)) { out.set(r.id, prev.id); continue; }
    last.set(k, r);
    // Службовий рядок архіву про повідомлення, яке стоїть поруч
    if (r.rank === ARCHIVE && SERVICE.test((r.text ?? "").trim())) {
      const near = free.find((x) => x.id !== r.id && !out.has(x.id) && Math.abs(x.at - r.at) <= 5_000 && !SERVICE.test((x.text ?? "").trim()));
      if (near) out.set(r.id, near.id);
    }
  }
  return out;
}

export const RANK = sql.raw(`case when m.external_id like 'kommo:%' then ${KOMMO} when m.meta->>'archive' = 'true' then ${ARCHIVE} else ${LIVE} end`);

/** Позначає копії в переписці цих людей. Нічого не видаляється: meta.dupOf ховає копію зі стрічки, пошуку й підрахунків */
export async function markCopies(ex: Executor, clientIds: string[]) {
  if (!clientIds.length) return 0;
  const rows = await ex.execute(sql`with m as (
      select m.id, m.client_id, c.channel_account_id as account, m.direction, m.sent_at, m.text, m.external_id, m.meta, m.created_at, c.external_id like 'comments:%' as comment
      from messages m join conversations c on c.id = m.conversation_id and c.kind = 'direct'
      where m.client_id in (${sql.join(clientIds.map((id) => sql`${id}::uuid`), sql`, `)}) and coalesce(m.meta->>'type', '') = ''
    ), near as (
      select m.*, lag(sent_at) over w as before, lead(sent_at) over w as after from m window w as (partition by client_id, account, direction order by sent_at)
    )
    select m.id, m.client_id || ':' || m.account || ':' || m.direction as chat, extract(epoch from m.sent_at)::float8 * 1000 as at, ${RANK} as rank, m.text, m.comment, m.meta->>'dupOf' as "dupOf",
      (select count(*) from attachments a where a.message_id = m.id)::int + coalesce(jsonb_array_length(case when jsonb_typeof(m.meta->'media') = 'array' then m.meta->'media' end), 0) as files
    from near m where m.sent_at - m.before <= interval '10 seconds' or m.after - m.sent_at <= interval '10 seconds'
    order by m.sent_at, m.created_at, m.id`) as unknown as (Copy & { chat: string })[];
  const chats = new Map<string, Copy[]>();
  for (const r of rows) chats.set(r.chat, [...(chats.get(r.chat) ?? []), { ...r, at: Number(r.at) }]);
  const found = [...chats.values()].flatMap((g) => [...matchCopies(g)].map(([id, keep]) => ({ id, keep })));
  for (let i = 0; i < found.length; i += 500) {
    await ex.execute(sql`update messages m set meta = coalesce(m.meta, '{}'::jsonb) || jsonb_build_object('dupOf', p.keep)
      from jsonb_to_recordset(${JSON.stringify(found.slice(i, i + 500))}::jsonb) as p(id uuid, keep text) where m.id = p.id`);
  }
  return found.length;
}

/** Усі люди, у кого є переписка з архіву чи Kommo, - порціями */
export async function markAllCopies(ex: Executor, batch = 300) {
  let after = "00000000-0000-0000-0000-000000000000", total = 0;
  for (;;) {
    const ids = await ex.execute(sql`select c.id from clients c where c.id > ${after}::uuid and exists (select 1 from messages m where m.client_id = c.id and m.meta->>'archive' = 'true')
      order by c.id limit ${batch}`) as unknown as { id: string }[];
    if (!ids.length) return total;
    total += await markCopies(ex, ids.map((r) => r.id));
    after = ids[ids.length - 1]!.id;
  }
}
