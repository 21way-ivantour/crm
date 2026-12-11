/**
 * Самоналаштування каналів без натискання кнопок (записи 57-58): як тільки на сторінці «Інтеграції» введено ключ,
 * worker сам підключає вебхук Unipile, знаходить Telegram-акаунти і запускає повне завантаження історії
 * для кожного акаунта, де його ще не було.
 */
import { and, eq, inArray, notInArray, sql } from "drizzle-orm";
import { db, schema } from "../db/client";
import { getSecret, setSecret } from "../lib/settings";
import { unipileCreateWebhook, unipileListAccounts } from "../connectors/unipileApi";

let last = 0;
export async function runAutoSetup(force = false) {
  if (!force && Date.now() - last < 10 * 60_000) return 0;
  last = Date.now();
  let changes = 0;
  if (await getSecret("UNIPILE_API_KEY")) {
    const base = (process.env.APP_URL ?? "").replace(/\/$/, "");
    if (base && !(await getSecret("UNIPILE_WEBHOOK_SECRET"))) {
      try {
        const w = await unipileCreateWebhook(`${base}/api/webhooks/unipile`);
        await setSecret("UNIPILE_WEBHOOK_SECRET", w.secret, null);
        changes++;
      } catch (e) { console.error("Автопідключення вебхука Unipile:", (e as Error).message); }
    }
    try {
      for (const a of await unipileListAccounts()) {
        const r = await db.insert(schema.channelAccounts).values({ provider: "unipile", platform: "telegram", externalId: a.id, name: `Telegram ${a.name}` })
          .onConflictDoNothing().returning({ id: schema.channelAccounts.id });
        changes += r.length;
      }
    } catch (e) { console.error("Пошук Telegram-акаунтів:", (e as Error).message); }
  }
  // Повне завантаження історії - для кожного акаунта посередників, де його ще не запускали
  const accounts = await db.select({ id: schema.channelAccounts.id }).from(schema.channelAccounts)
    .where(and(inArray(schema.channelAccounts.provider, ["zernio", "unipile"]), sql`${schema.channelAccounts.externalId} <> 'unknown'`,
      notInArray(schema.channelAccounts.id, db.select({ id: schema.syncJobs.channelAccountId }).from(schema.syncJobs))));
  for (const a of accounts) {
    await db.insert(schema.syncJobs).values({ channelAccountId: a.id });
    changes++;
  }
  // Постійна синхронізація (запис 61): кожні 6 годин - свіжий список чатів; нові чати і пропущені повідомлення догружаються
  const stale = await db.execute(sql`select a.id from channel_accounts a
    where a.provider in ('zernio','unipile') and a.external_id <> 'unknown' and a.is_active
    and not exists (select 1 from sync_jobs j where j.channel_account_id = a.id and (j.status in ('queued','running') or j.created_at > now() - interval '6 hours'))`);
  for (const r of stale as unknown as { id: string }[]) {
    await db.insert(schema.syncJobs).values({ channelAccountId: r.id });
    changes++;
  }
  return changes;
}
