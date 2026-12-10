/**
 * ChatPlace: подія «підписка» з кроку HTTP-запит в автоматизації. Формат тіла задаємо самі (див. README):
 * { "event":"subscription", "subscriber_id":"{{id}}", "instagram_id":"...", "username":"{{username}}", "name":"{{name}}",
 *   "account":"<ID акаунта Instagram у Zernio>", "trigger":"<ключове слово/допис>", "ad_id":"", "utm_campaign":"", "event_id":"" }
 * Якщо ChatPlace не дає справжній Instagram ID, створюється тимчасова особа chatplace:<id>, яку пізніше
 * склеюємо з повідомленням Zernio за username.
 */
import type { ParsedWebhook } from "./types";
import { checkSharedSecret, pick, sha, str, toDate } from "./util";

export const verifyChatplace = (headers: Headers, url: URL, secret: string | undefined = process.env.CHATPLACE_WEBHOOK_SECRET) => checkSharedSecret(secret, headers, url);

export function parseChatplace(body: any): ParsedWebhook {
  const eventType = String(pick(body, "event") ?? "subscription");
  const subscriberId = str(pick(body, "subscriber_id", "id"));
  const at = toDate(pick(body, "timestamp", "date"));
  const day = at.toISOString().slice(0, 10);
  const externalEventId = String(pick(body, "event_id") ?? `${eventType}:${subscriberId}:${str(pick(body, "trigger")) ?? ""}:${day}`);
  if (eventType !== "subscription" || !subscriberId) return { externalEventId: externalEventId || sha(JSON.stringify(body)), eventType, events: [{ kind: "ignored", reason: "not subscription" }] };
  const igId = str(pick(body, "instagram_id", "ig_id", "user_id"));
  const platform = String(pick(body, "platform") ?? "instagram").toLowerCase() === "telegram" ? "telegram" as const : "instagram" as const;
  const adId = str(pick(body, "ad_id"));
  const utm = {
    utmSource: str(pick(body, "utm_source")), utmMedium: str(pick(body, "utm_medium")), utmCampaign: str(pick(body, "utm_campaign")),
    utmContent: str(pick(body, "utm_content")), utmTerm: str(pick(body, "utm_term")),
  };
  const hasRef = adId || Object.values(utm).some(Boolean);
  return {
    externalEventId, eventType,
    events: [{
      kind: "subscription",
      // Особа привʼязується до акаунта Instagram у Zernio, щоб потім збігтися з листуванням
      provider: platform === "telegram" ? "unipile" : "zernio", platform,
      accountExternalId: String(pick(body, "account") ?? "chatplace"),
      contact: {
        externalUserId: igId ?? `chatplace:${subscriberId}`,
        username: str(pick(body, "username")), displayName: str(pick(body, "name", "full_name")),
        phone: str(pick(body, "phone")), email: str(pick(body, "email")),
      },
      at, trigger: str(pick(body, "trigger")),
      referral: hasRef ? { adId, source: adId ? "ADS" : null, ...utm, raw: body } : null,
    }],
  };
}
