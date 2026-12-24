/**
 * Перенесення вебхуків на основну адресу CRM (запис 148).
 * Нову адресу спершу перевіряємо з сервера, і лише потім переводимо на неї посередників. Стара адреса весь цей час приймає події.
 * Unipile: створюємо вебхук на новій адресі, старий прибираємо наступним проходом (через 10 хв) - без перерви в повідомленнях.
 * Zernio: у наявному вебхуку змінюємо лише адресу.
 */
import { db } from "../db/client";
import { getSecret, setSecret } from "../lib/settings";
import { appBase, movedWebhookUrl } from "../lib/address";
import { unipileCreateWebhook, unipileDeleteWebhook, unipileListWebhooks } from "../connectors/unipileApi";
import { zernioListWebhooks, zernioMoveWebhook } from "../connectors/zernioWebhooks";
import { loadState, saveState } from "./syncState";

const UNIPILE_PATH = "/api/webhooks/unipile", ZERNIO_PATH = "/api/webhooks/zernio";
type Hook = { url: string; active: boolean; failures: number; lastFiredAt: string | null };
export type WebhookState = { base: string; unipile: string; unipileOld: number; zernio: Hook[]; checkedAt: string; error: string | null };

export const webhookState = (ex: Parameters<typeof loadState>[0]) => loadState<WebhookState>(ex, "webhooks");

const answers = (base: string) => fetch(`${base}/api/health`, { redirect: "manual", signal: AbortSignal.timeout(10_000) })
  .then(async (r) => r.ok && (await r.json())?.ok === true).catch(() => false);

export async function moveWebhooks(): Promise<number> {
  const base = appBase();
  if (!base) return 0;
  const s = await webhookState(db);
  const next: WebhookState = { base, unipile: s.unipile ?? "", unipileOld: 0, zernio: [], checkedAt: new Date().toISOString(), error: null };
  const errors: string[] = [];
  let changes = 0;
  if (!(await answers(base))) {
    await saveState(db, "webhooks", { ...s, checkedAt: next.checkedAt, error: `Адреса ${base} не відповідає` });
    return 0;
  }
  if (await getSecret("UNIPILE_API_KEY")) {
    try {
      const url = `${base}${UNIPILE_PATH}`;
      if (s.unipile !== url || !(await getSecret("UNIPILE_WEBHOOK_SECRET"))) {
        const w = await unipileCreateWebhook(url);
        await setSecret("UNIPILE_WEBHOOK_SECRET", w.secret, null);
        next.unipile = url;
        changes++;
      } else {
        for (const w of await unipileListWebhooks()) {
          if (!movedWebhookUrl(w.url, UNIPILE_PATH, base)) continue;
          await unipileDeleteWebhook(w.id);
          changes++;
        }
      }
      next.unipileOld = (await unipileListWebhooks()).filter((w) => movedWebhookUrl(w.url, UNIPILE_PATH, base)).length;
    } catch (e) { errors.push(`Unipile: ${(e as Error).message}`); }
  }
  if (await getSecret("ZERNIO_API_KEY")) {
    try {
      for (let w of await zernioListWebhooks()) {
        const url = movedWebhookUrl(w.url, ZERNIO_PATH, base);
        if (url) { w = await zernioMoveWebhook(w.id, url); changes++; }
        if (URL.canParse(w.url) && new URL(w.url).pathname === ZERNIO_PATH) next.zernio.push({ url: w.url.replace(/\?.*$/, ""), active: w.isActive, failures: w.failures, lastFiredAt: w.lastFiredAt });
      }
    } catch (e) { errors.push(`Zernio: ${(e as Error).message}`); }
  }
  next.error = errors.join("; ").slice(0, 500) || null;
  if (next.error) console.error("Адреси вебхуків:", next.error);
  await saveState(db, "webhooks", next);
  return changes;
}
