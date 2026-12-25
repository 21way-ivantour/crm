/**
 * Що відбувається в розмові (запис 133): чи чекає клієнт відповіді, чи отримав ціну або дати й замовк, коли про себе нагадати,
 * а також поля угоди, які видно з переписки: напрямок, заїзд, кількість людей. Рахується після кожного повідомлення
 * і фоном - для догруженої історії. Те, що менеджер заповнив або змінив сам, не перезаписується.
 */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { schema, type Executor } from "../db/client";
import { datesIn, hasOffer, isNoise, isRefusal, mentionsNewYear, peopleIn } from "../lib/chatFacts";
import { countriesIn, NAMED_TOURS, namedTour, sameCountry } from "../lib/countries";
import { addDays, kyivDay, kyivTime } from "../lib/kyiv";
import { matchCta } from "./cta";
import { SYSTEM, recordFieldChanges } from "./audit";
import { moveDeal, stageBeforeSleep } from "./deals";
import { PIPELINES, STAGE, stageId } from "./refs";
import { loadState, saveState } from "./syncState";
import { loadDirections, matchDirection } from "./touchpoints";

const DAY = 86400_000;
/** Через скільки днів нагадати, якщо людина мовчить: після 1-го, 2-го і кожного наступного нашого повідомлення поспіль */
const GAPS = [2, 5, 14];
/** Хто відмовився чи відклав, тому нагадуємо не раніше */
const REFUSED_GAP = 14;
/** Тиша, після якої угода переходить у «Сплячі» */
export const SLEEP_DAYS = 30;
/** Скільки останніх повідомлень людини читаємо */
const DEPTH = 40;
const REMIND_HOUR = 9;

export type ChatMsg = {
  id: string; clientId: string; direction: "in" | "out"; auto: boolean; mailing: boolean; text: string | null; at: Date;
  type: string | null; story: string | null; post: string | null; files: number;
};

/** Останні повідомлення людей у всіх каналах, від старих до нових */
export async function chatOf(ex: Executor, clientIds: string[], depth = DEPTH): Promise<Map<string, ChatMsg[]>> {
  const out = new Map<string, ChatMsg[]>();
  if (!clientIds.length) return out;
  const rows = await ex.execute(sql`select m.id, m.client_id as "clientId", m.direction::text as direction, m.sender_type = 'automation' as auto,
      coalesce(m.meta->>'mailing', '') = 'true' as mailing, m.text, m.sent_at as at, m.meta->>'type' as type, m.meta->>'story' as story,
      coalesce(m.meta->>'postText', m.meta->>'adTitle') as post, (select count(*)::int from attachments a where a.message_id = m.id) as files
    from unnest(${sql`array[${sql.join(clientIds.map((c) => sql`${c}::uuid`), sql`, `)}]`}) as c(id)
    cross join lateral (select * from messages x where x.client_id = c.id and x.deleted_at is null and (x.meta->>'dupOf') is null
      order by x.sent_at desc limit ${depth}) m`) as unknown as (Omit<ChatMsg, "at"> & { at: string })[];
  for (const r of rows) {
    const list = out.get(r.clientId) ?? [];
    list.push({ ...r, at: new Date(r.at) });
    out.set(r.clientId, list);
  }
  for (const list of out.values()) list.sort((a, b) => +a.at - +b.at);
  return out;
}

export type Reading = { askedAt: Date | null; asked: ChatMsg | null; offeredAt: Date | null; talkedAt: Date | null; lastIn: Date | null; lastOut: Date | null; followUps: number; refused: boolean };

/** Розбір розмови. Розсилки й відповіді ботів не рахуються: на них людина не відповідала, і запитання вони не закривають */
export function readChat(msgs: ChatMsg[], ignoredAt: Date | null = null): Reading {
  const talk = msgs.filter((m) => !m.mailing && !m.auto && m.type !== "reaction");
  const lastOut = talk.filter((m) => m.direction === "out").at(-1)?.at ?? null;
  const ins = talk.filter((m) => m.direction === "in");
  const lastIn = ins.at(-1)?.at ?? null;
  const waiting = ins.filter((m) => (!lastOut || m.at > lastOut) && (!ignoredAt || m.at > ignoredAt) && !isNoise(m));
  const after = talk.filter((m) => m.direction === "out" && (!lastIn || m.at > lastIn));
  return {
    askedAt: waiting[0]?.at ?? null, asked: waiting.at(-1) ?? null,
    offeredAt: talk.filter((m) => m.direction === "out" && hasOffer(m.text)).at(-1)?.at ?? null,
    talkedAt: talk.at(-1)?.at ?? null, lastIn, lastOut, followUps: Math.max(0, new Set(after.map((m) => kyivDay(m.at))).size - 1),
    refused: isRefusal(ins.filter((m) => !isNoise(m)).at(-1)?.text),
  };
}

/** Коли людина, що замовкла, має зʼявитися в «Сьогодні»; null - не потрібно (чекає на нас, діалогу не було або минуло понад місяць) */
export function remindAt(r: Reading, now = new Date()): Date | null {
  if (r.askedAt || !r.lastOut || !r.lastIn || !r.talkedAt) return null;
  if (+now - +r.talkedAt > SLEEP_DAYS * DAY || +r.talkedAt - +r.lastIn > 60 * DAY) return null;
  return kyivTime(addDays(kyivDay(r.talkedAt), r.refused ? REFUSED_GAP : GAPS[Math.min(r.followUps, GAPS.length - 1)]!), REMIND_HOUR);
}

type Dir = { id: string; name: string; aliases: string[] };
type Dep = { id: string; directionId: string | null; direction: string | null; startDate: string; endDate: string | null; createdAt: string };
/** Повідомлення про тур з власною назвою: сам текст або допис, на який людина відповіла */
const tourIn = (m: ChatMsg) => (m.mailing || m.auto ? null : namedTour(m.text) ?? (m.direction === "in" ? namedTour(m.post) : null));

/** Напрямок з переписки: останнє повідомлення клієнта, де названо одну країну; якщо таких немає - наше повідомлення */
export function directionFrom(msgs: ChatMsg[], directions: Dir[]): string | null {
  const byText = (text: string | null) => {
    if (!text) return null;
    const cta = matchCta(text)?.direction;
    if (cta) return directions.find((d) => d.name.toLowerCase() === cta.toLowerCase())?.id ?? matchDirection(cta, directions);
    const all = countriesIn(text);
    if (all.length > 1 && !(all.length === 2 && /мадейр\p{L}*\s*(\+|та|і|й)\s*азор/iu.test(text))) return null;
    return matchDirection(text, directions);
  };
  for (const side of ["in", "out"] as const) {
    for (const m of [...msgs].reverse()) {
      if (m.direction !== side || m.mailing || m.auto) continue;
      const id = byText(m.text) ?? (side === "in" ? byText(m.post) : null);
      if (!id) continue;
      const name = directions.find((d) => d.id === id)!.name;
      // Питали про ретрит з Шоптенко, а далі пишуть просто «Мадейра» - це той самий тур
      const tour = NAMED_TOURS.find((t) => countriesIn(name).includes(t.country) && msgs.some((x) => x.direction === "in" && tourIn(x) === t));
      if (tour) return directions.find((d) => namedTour(d.name) === tour)?.id ?? id;
      if (!msgs.some((x) => x.direction === "in" && (mentionsNewYear(x.text) || mentionsNewYear(x.post)))) return id;
      return directions.find((d) => mentionsNewYear(d.name) && sameCountry(d.name, name))?.id ?? id;
    }
  }
  return null;
}

/** Заїзд, який назвав клієнт (дата, місяць чи Новий рік), якщо в цьому напрямку він такий один */
export function departureFrom(msgs: ChatMsg[], direction: Dir | null, departures: Dep[]): string | null {
  if (!direction) return null;
  const same = departures.filter((d) => sameCountry(d.direction, direction.name));
  const one = (list: Dep[]) => (list.length === 1 ? list[0]!.id : null);
  // У туру з власною назвою заїзд один - людина питає саме про нього
  if (namedTour(direction.name) && same.length === 1) return same[0]!.id;
  for (const m of [...msgs].reverse()) {
    if (m.direction !== "in" || !m.text) continue;
    const open = same.filter((d) => d.startDate >= kyivDay(m.at));
    if (!open.length) continue;
    const dates = datesIn(m.text);
    const hit = (d: Dep, h: (typeof dates)[number]) => {
      const [y, mo, day] = d.startDate.split("-").map(Number);
      return mo === h.month && (h.day == null || h.day === day) && (h.year == null || h.year === y);
    };
    const exact = dates.filter((h) => h.day != null).flatMap((h) => open.filter((d) => hit(d, h)));
    const id = one([...new Set(exact)]) ?? (exact.length ? null : one([...new Set(dates.filter((h) => h.day == null).flatMap((h) => open.filter((d) => hit(d, h))))]))
      ?? (mentionsNewYear(m.text) ? one(open.filter((d) => d.startDate.slice(5) <= "12-31" && d.startDate.slice(5) >= "12-20" && (d.endDate ?? "") > `${d.startDate.slice(0, 4)}-12-31`)) : null);
    if (id) return id;
  }
  return null;
}

/** Останнє повідомлення, де людина питає про тур з власною назвою, якщо після нього вона не перейшла на іншу країну */
export function askedTour(msgs: ChatMsg[], directions: Dir[]): { direction: Dir; at: Date } | null {
  const last = msgs.filter((m) => m.direction === "in" && tourIn(m)).at(-1);
  if (!last) return null;
  const direction = directions.find((d) => d.id === directionFrom(msgs, directions));
  return direction && namedTour(direction.name) ? { direction, at: last.at } : null;
}

/** «Анна · Мадейра» → «Анна · Мадейра з Оленою Шоптенко»: назву, яку дала CRM, оновлюємо разом з напрямком */
export function retitle(title: string, from: string | null | undefined, to: string): string {
  const tail = [from, "Звернення"].find((x) => x && title.endsWith(` · ${x}`));
  return tail ? `${title.slice(0, -tail.length)}${to}` : title;
}

/** Без кешу: повторне завантаження таблиці бронювань видаляє й додає виїзди */
export async function upcoming(ex: Executor): Promise<Dep[]> {
  return await ex.execute(sql`select d.id, d.direction_id as "directionId", dir.name as direction, d.start_date::text as "startDate", d.end_date::text as "endDate", d.created_at as "createdAt"
    from departures d left join directions dir on dir.id = d.direction_id where d.start_date >= current_date - 1 and coalesce(d.status, '') !~* 'скасов|закрит' order by d.start_date`) as unknown as Dep[];
}

type DealFacts = Pick<typeof schema.deals.$inferSelect, "directionId" | "departureId">;
/**
 * Напрямок і заїзд туру з власною назвою: замінюють те, що стояло. Не чіпаємо лише те, що менеджер вибрав уже після цього повідомлення.
 * «Мадейра», вибрана до появи туру в CRM, не рахується: вибрати сам тур тоді було неможливо.
 */
export function tourFields(d: DealFacts, tour: { direction: Dir; at: Date }, directions: Dir[], departures: Dep[], byUser: { directionId?: Date; departureId?: Date }): Partial<DealFacts> {
  const deps = departures.filter((x) => x.directionId === tour.direction.id);
  const current = countriesIn(directions.find((x) => x.id === d.directionId)?.name);
  const sameLand = !current.length || current.includes(namedTour(tour.direction.name)?.country ?? "");
  const since = Math.max(+tour.at, ...(sameLand ? deps.map((x) => +new Date(x.createdAt)) : []));
  const chosen = (at?: Date) => !!at && +at > since;
  if (d.directionId !== tour.direction.id && chosen(byUser.directionId)) return {};
  const fits = deps.some((x) => x.id === d.departureId);
  return {
    ...(d.directionId !== tour.direction.id ? { directionId: tour.direction.id } : {}),
    ...(!fits && deps.length === 1 && !chosen(byUser.departureId) ? { departureId: deps[0]!.id } : {}),
  };
}

/** Етапи, де менеджер веде людину до броні */
const LIVE = [STAGE.newInquiry, STAGE.inWork, STAGE.qualification, STAGE.conversation] as string[];
const same = (a: Date | null, b: Date | null) => (a ? +a : 0) === (b ? +b : 0);

/** Перерахувати відкриті угоди цих людей. Повертає, скільки угод змінено */
export async function refreshSignals(ex: Executor, clientIds: string[], now = new Date()): Promise<number> {
  const ids = [...new Set(clientIds)];
  if (!ids.length) return 0;
  const deals = await ex.select({ d: schema.deals, stage: schema.stages.code, pipeline: schema.pipelines.code }).from(schema.deals)
    .innerJoin(schema.stages, eq(schema.stages.id, schema.deals.stageId)).innerJoin(schema.pipelines, eq(schema.pipelines.id, schema.deals.pipelineId))
    .where(and(inArray(schema.deals.clientId, ids), eq(schema.deals.status, "open"), isNull(schema.deals.deletedAt)));
  if (!deals.length) return 0;
  const chats = await chatOf(ex, [...new Set(deals.map((x) => x.d.clientId))]);
  const directions = await loadDirections(ex);
  const departures = await upcoming(ex);
  const touched = new Map((await ex.execute(sql`select entity_id::text || ':' || field as k, max(created_at) as at from field_history where entity = 'deal' and user_id is not null
    and field in ('directionId', 'departureId', 'peopleCount') and entity_id in (${sql.join(deals.map((x) => sql`${x.d.id}`), sql`, `)}) group by 1`) as unknown as { k: string; at: string }[]).map((r) => [r.k, new Date(r.at)]));
  let changed = 0;
  for (const { d, stage, pipeline } of deals) {
    const msgs = chats.get(d.clientId) ?? [];
    const cf = (d.customFields ?? {}) as { askedIgnoredAt?: string };
    const r = readChat(msgs, cf.askedIgnoredAt ? new Date(cf.askedIgnoredAt) : null);
    const set: Partial<typeof schema.deals.$inferInsert> = {};
    if (!same(d.askedAt, r.askedAt)) set.askedAt = r.askedAt;
    if (!same(d.offeredAt, r.offeredAt)) set.offeredAt = r.offeredAt;
    if (!same(d.talkedAt, r.talkedAt)) set.talkedAt = r.talkedAt;

    const remind = pipeline === PIPELINES.main && LIVE.includes(stage) ? remindAt(r, now) : null;
    if (!same(d.remindAt, remind)) set.remindAt = remind;

    if (pipeline === PIPELINES.main) {
      const own = msgs.filter((m) => +m.at >= +d.createdAt - 2 * DAY);
      const free = (f: "directionId" | "departureId" | "peopleCount") => d[f] == null && !touched.has(`${d.id}:${f}`);
      const tour = d.advancePaidAt ? null : askedTour(own, directions);
      if (tour) Object.assign(set, tourFields(d, tour, directions, departures, { directionId: touched.get(`${d.id}:directionId`), departureId: touched.get(`${d.id}:departureId`) }));
      if (!set.directionId && free("directionId")) { const v = directionFrom(own, directions); if (v) set.directionId = v; }
      if (!set.departureId && free("departureId") && !d.advancePaidAt) {
        const dirId = set.directionId ?? d.directionId;
        const v = departureFrom(own, directions.find((x) => x.id === dirId) ?? null, departures);
        if (v) set.departureId = v;
      }
      if (free("peopleCount")) {
        const v = [...own].reverse().map((m) => (m.direction === "in" ? peopleIn(m.text) : null)).find((n) => n != null);
        if (v) set.peopleCount = v;
      }
      const to = set.directionId && directions.find((x) => x.id === set.directionId);
      if (to) set.title = retitle(d.title, directions.find((x) => x.id === d.directionId)?.name, to.name);
    }
    if (!Object.keys(set).length && d.signalsAt) continue;
    await ex.update(schema.deals).set({ ...set, signalsAt: now }).where(eq(schema.deals.id, d.id));
    const facts = Object.fromEntries((["directionId", "departureId", "peopleCount"] as const).filter((k) => set[k] != null).map((k) => [k, set[k]]));
    if (Object.keys(facts).length) await recordFieldChanges(ex, SYSTEM, "deal", d.id, d as Record<string, unknown>, facts);
    changed++;
  }
  return changed;
}

/** Фоном: угоди, які ще не розбирали, потім люди з новими повідомленнями (зокрема догруженими з історії) */
export async function runSignals(ex: Executor, limit = 150): Promise<number> {
  const fresh = await ex.execute(sql`select client_id as id from deals where status = 'open' and deleted_at is null and signals_at is null
    order by last_activity_at desc limit ${limit}`) as unknown as { id: string }[];
  if (fresh.length) { await refreshSignals(ex, fresh.map((r) => r.id)); return fresh.length; }
  const st = await loadState<{ after: string }>(ex, "signals");
  // Перетин у хвилину: довга транзакція могла зберегти повідомлення з ранішим часом
  const rows = await ex.execute(sql`select client_id as id, created_at::text as at from messages
    where created_at > ${st.after ?? new Date(Date.now() - 3600_000).toISOString()}::timestamptz - interval '1 minute' order by created_at limit 3000`) as unknown as { id: string | null; at: string }[];
  const last = rows.at(-1)?.at;
  const n = await refreshSignals(ex, rows.flatMap((r) => (r.id ? [r.id] : [])));
  if (last && last !== st.after) await saveState(ex, "signals", { after: last });
  return n;
}

/**
 * «Сплячі»: 30 днів ніхто нікому не писав - угода йде з «В роботі» (та інших робочих етапів) у «Сплячі». Не чіпаємо, якщо є аванс чи бронь,
 * менеджер поставив задачу на майбутнє чи нещодавно сам переніс угоду. Розсилка теж рахується повідомленням: її отримувач
 * одразу «В роботі» (запис 131). Напише людина - угода повернеться сама (bumpDealOnInbound).
 */
export async function runSleeping(ex: Executor, limit = 200, now = new Date()): Promise<number> {
  const t = sql`${new Date(+now - SLEEP_DAYS * DAY).toISOString()}::timestamptz`;
  const rows = await ex.execute(sql`select d.id from deals d join stages s on s.id = d.stage_id join pipelines p on p.id = d.pipeline_id and p.code = ${PIPELINES.main}
    where d.status = 'open' and d.deleted_at is null and d.advance_paid_at is null and d.signals_at is not null
      and s.code in (${sql.join(LIVE.map((c) => sql`${c}`), sql`, `)}) and d.created_at < ${t}
      and case when exists (select 1 from messages m where m.client_id = d.client_id) then not exists (select 1 from messages m where m.client_id = d.client_id and m.sent_at >= ${t})
        else d.last_activity_at < ${t} end
      and not exists (select 1 from deal_stage_history h where h.deal_id = d.id and h.created_at >= ${t} and (h.by_user_id is not null or h.reason like 'client_%' or h.reason like 'woke_%'))
      and not exists (select 1 from bookings b where b.deal_id = d.id and b.status <> 'Відміна')
      and not exists (select 1 from tasks k where k.deal_id = d.id and k.status = 'open' and k.kind = 'manual' and k.due_at > ${now.toISOString()}::timestamptz)
    order by d.last_activity_at limit ${limit}`) as unknown as { id: string }[];
  if (!rows.length) return wakeSleeping(ex, limit, now);
  const to = await stageId(ex, PIPELINES.main, STAGE.sleeping);
  for (const r of rows) await moveDeal(ex, SYSTEM, r.id, to, { reason: "auto_sleeping", at: now });
  await ex.update(schema.deals).set({ remindAt: null, askedAt: null }).where(inArray(schema.deals.id, rows.map((r) => r.id)));
  return rows.length;
}

/** Зворотний прохід: переписку догрузили з історії або картки обʼєднали, і тиші насправді не було. Угоду, яку поклав у «Сплячі» менеджер, будить лише нове повідомлення */
async function wakeSleeping(ex: Executor, limit: number, now: Date): Promise<number> {
  const rows = await ex.execute(sql`select d.id, d.stage_id, m.direction::text as dir from deals d join stages s on s.id = d.stage_id and s.code = ${STAGE.sleeping}
    join pipelines p on p.id = d.pipeline_id and p.code = ${PIPELINES.main}
    left join lateral (select by_user_id from deal_stage_history where deal_id = d.id and to_stage_id = d.stage_id order by created_at desc limit 1) h on true
    join lateral (select direction, sent_at from messages where client_id = d.client_id and deleted_at is null order by sent_at desc limit 1) m on true
    where d.status = 'open' and d.deleted_at is null
      and m.sent_at > case when h.by_user_id is null then ${new Date(+now - SLEEP_DAYS * DAY).toISOString()}::timestamptz else d.stage_changed_at end limit ${limit}`) as unknown as { id: string; stage_id: string; dir: string }[];
  for (const r of rows) await moveDeal(ex, SYSTEM, r.id, await stageBeforeSleep(ex, r.id, r.stage_id), { reason: r.dir === "in" ? "woke_client" : "woke_us", at: now });
  if (rows.length) await ex.update(schema.deals).set({ signalsAt: null }).where(inArray(schema.deals.id, rows.map((r) => r.id)));
  return rows.length;
}
