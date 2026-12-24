/**
 * Старі угоди туру з власною назвою (запис 139). Поки «Мадейри з Оленою Шоптенко» в CRM не було, такі звернення лягали в «Мадейру»
 * або лишались без напрямку. Один прохід по всіх угодах, відкритих і закритих; нові звернення веде signals.ts.
 */
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { schema, type Executor } from "../db/client";
import { countriesIn, NAMED_TOURS, namedTour } from "../lib/countries";
import { recordFieldChanges, SYSTEM } from "./audit";
import { askedTour, chatOf, directionFrom, retitle, tourFields, upcoming } from "./signals";
import { loadState, saveState } from "./syncState";
import { loadDirections } from "./touchpoints";

const KEY = "tours";
/** Повідомлення, з якого почалась угода, може бути трохи старшим за неї */
const LEAD_IN = 2 * 86400_000;
/** Грубий відбір у базі, точну перевірку робить namedTour */
const LIKE = ["%шоптенк%", "%Шоптенк%", "%ШОПТЕНК%", "%shoptenko%", "%dancep%", "%ретрит%мадейр%", "%ретрит%Мадейр%"];

export async function runTourBackfill(ex: Executor): Promise<number> {
  const st = await loadState<{ done: string[] }>(ex, KEY);
  const todo = NAMED_TOURS.filter((t) => !st.done?.includes(t.key));
  if (!todo.length) return 0;
  const directions = await loadDirections(ex);
  if (!todo.every((t) => directions.some((d) => namedTour(d.name) === t))) return 0;
  const like = sql`array[${sql.join(LIKE.map((x) => sql`${x}`), sql`, `)}]`;
  const ids = (await ex.execute(sql`select distinct client_id as id from messages where client_id is not null and deleted_at is null and text ilike any (${like})`) as unknown as { id: string }[]).map((r) => r.id);
  let changed = 0;
  if (ids.length) {
    const departures = await upcoming(ex);
    const chats = await chatOf(ex, ids, 1000);
    const deals = await ex.select().from(schema.deals).where(and(inArray(schema.deals.clientId, ids), isNull(schema.deals.deletedAt))).orderBy(asc(schema.deals.createdAt));
    const byUser = new Map((await ex.execute(sql`select entity_id::text || ':' || field as k, max(created_at) as at from field_history where entity = 'deal' and user_id is not null
      and field in ('directionId', 'departureId') and entity_id in (select id from deals where client_id = any (${sql`array[${sql.join(ids.map((x) => sql`${x}::uuid`), sql`, `)}]`})) group by 1`) as unknown as { k: string; at: string }[])
      .map((r) => [r.k, new Date(r.at)]));
    for (const d of deals) {
      // Людина вже їде в інший виїзд
      if (d.advancePaidAt && d.departureId) continue;
      const same = deals.filter((x) => x.clientId === d.clientId);
      const i = same.indexOf(d);
      const from = i ? +d.createdAt - LEAD_IN : 0, to = same[i + 1] ? +same[i + 1]!.createdAt - LEAD_IN : Infinity;
      const msgs = (chats.get(d.clientId) ?? []).filter((m) => +m.at >= from && +m.at < to);
      const tour = askedTour(msgs, directions) ?? offeredTour(msgs, directions, d.directionId, byUser.has(`${d.id}:directionId`));
      if (!tour) continue;
      const set = tourFields(d, tour, directions, departures, { directionId: byUser.get(`${d.id}:directionId`), departureId: byUser.get(`${d.id}:departureId`) });
      if (!Object.keys(set).length) continue;
      const title = set.directionId ? retitle(d.title, directions.find((x) => x.id === d.directionId)?.name, tour.direction.name) : d.title;
      await ex.update(schema.deals).set({ ...set, title }).where(eq(schema.deals.id, d.id));
      await recordFieldChanges(ex, SYSTEM, "deal", d.id, d as Record<string, unknown>, set);
      changed++;
    }
  }
  await saveState(ex, KEY, { done: NAMED_TOURS.map((t) => t.key) });
  return changed;
}

/** Тур запропонували ми, а людина країни не називала: напрямок угоди - цей тур, а не «Мадейра» з нашого ж повідомлення */
function offeredTour(msgs: Parameters<typeof directionFrom>[0], directions: Parameters<typeof directionFrom>[1], current: string | null, byUser: boolean) {
  const direction = directions.find((d) => d.id === directionFrom(msgs, directions));
  const tour = namedTour(direction?.name);
  const at = msgs.filter((m) => namedTour(m.text)).at(-1)?.at;
  if (!direction || !tour || !at) return null;
  const now = countriesIn(directions.find((d) => d.id === current)?.name);
  return !now.length || (!byUser && now.includes(tour.country)) ? { direction, at } : null;
}
