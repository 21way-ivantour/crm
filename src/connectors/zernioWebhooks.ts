/** Вебхуки в Zernio: docs.zernio.com/webhooks (GET і PUT /v1/webhooks/settings) */
import { getSecret } from "../lib/settings";
import { ZERNIO_V1 } from "./send";

export type ZernioWebhook = { id: string; url: string; isActive: boolean; failures: number; lastFiredAt: string | null };

async function call(init: RequestInit = {}) {
  const key = await getSecret("ZERNIO_API_KEY");
  if (!key) throw new Error("Не задано ключ API Zernio");
  const res = await fetch(`${ZERNIO_V1}/webhooks/settings`, {
    ...init, headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, signal: AbortSignal.timeout(20_000),
  });
  const b: any = await res.json().catch(() => ({}));
  // Тіло відповіді в помилку не беремо: у ньому може бути секрет вебхука
  if (!res.ok) throw new Error(`Zernio ${res.status}: ${String(b?.error?.message ?? b?.error ?? b?.message ?? "").slice(0, 200)}`);
  return b;
}

const toWebhook = (w: any): ZernioWebhook => ({
  id: String(w?._id ?? w?.id ?? ""), url: String(w?.url ?? ""), isActive: w?.isActive !== false,
  failures: Number(w?.failureCount ?? 0) || 0, lastFiredAt: w?.lastFiredAt ? String(w.lastFiredAt) : null,
});

export async function zernioListWebhooks(): Promise<ZernioWebhook[]> {
  return ((await call())?.webhooks ?? []).map(toWebhook).filter((w: ZernioWebhook) => w.id && w.url);
}

/** Змінює лише адресу. Секрет передаємо той самий, яким CRM перевіряє підпис, - події, акаунти й назва лишаються */
export async function zernioMoveWebhook(id: string, url: string): Promise<ZernioWebhook> {
  const secret = await getSecret("ZERNIO_WEBHOOK_SECRET");
  return toWebhook((await call({ method: "PUT", body: JSON.stringify({ webhookId: id, url, ...(secret ? { secret } : {}) }) }))?.webhook);
}
