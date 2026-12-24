/**
 * Дублі угод (запис 141). Те саме звернення в одному каналі дає два записи: угоду CRM із живої переписки і закриту угоду з Kommo,
 * яку імпорт приносить окремо - людина стоїть і в «В роботі», і у «Відмова», а закриття рахується ще раз.
 * Лишаємо угоду з переписки: у ній повідомлення, джерело й задачі. Дані Kommo переходять у неї, копія ховається (мʼяке видалення).
 */
import { eq, sql } from "drizzle-orm";
import { schema, type Executor } from "../db/client";
import { audit, SYSTEM } from "./audit";

/** Kommo і CRM заводять угоду з того самого першого повідомлення; добу лишаємо на різницю між вебхуком і догрузкою історії */
const SAME_APPEAL = sql.raw(`interval '1 day'`);

export async function foldKommoDeals(ex: Executor, limit = 500) {
  const pairs = await ex.execute(sql`select distinct on (k.id) k.id as copy, l.id as keep, k.title from deals k
      join deals l on l.client_id = k.client_id and l.pipeline_id = k.pipeline_id and l.id <> k.id and l.deleted_at is null and not l.custom_fields ? 'kommo'
        and l.created_at between k.created_at - ${SAME_APPEAL} and k.created_at + ${SAME_APPEAL}
      where k.deleted_at is null and k.status = 'lost' and k.custom_fields ? 'kommo' and k.advance_paid_at is null and not exists (select 1 from bookings b where b.deal_id = k.id)
      order by k.id, abs(extract(epoch from l.created_at - k.created_at)) limit ${limit}`) as unknown as { copy: string; keep: string; title: string }[];
  const taken = new Set<string>();
  let folded = 0;
  for (const p of pairs) {
    // Дві угоди Kommo біля однієї живої: друга - окреме звернення
    if (taken.has(p.keep)) continue;
    taken.add(p.keep);
    await ex.transaction(async (tx) => {
      await tx.execute(sql`update deals l set custom_fields = coalesce(l.custom_fields, '{}'::jsonb) || jsonb_build_object('kommo', k.custom_fields->'kommo')
        from deals k where l.id = ${p.keep} and k.id = ${p.copy}`);
      await tx.update(schema.deals).set({
        deletedAt: new Date(), deleteReason: "Копія з Kommo: це звернення вже є угодою CRM",
        customFields: sql`${schema.deals.customFields} || ${JSON.stringify({ mergedIntoDealId: p.keep })}::jsonb`,
      }).where(eq(schema.deals.id, p.copy));
      for (const t of [schema.tasks, schema.notes, schema.touchpoints, schema.clientReviews, schema.clientDocuments]) {
        await tx.update(t).set({ dealId: p.keep }).where(eq(t.dealId, p.copy));
      }
      await audit(tx, SYSTEM, "deal.fold", "deal", p.copy, { into: p.keep, title: p.title });
    });
    folded++;
  }
  return folded;
}
