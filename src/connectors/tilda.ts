/**
 * Tilda: заявки з форм сайту (вебхук «Інші: Webhook»). Tilda надсилає форму як x-www-form-urlencoded
 * або JSON; при підключенні шле тестовий запит test=test. UTM - у прихованих полях utm_* або в COOKIES (TILDAUTM).
 */
import type { ParsedWebhook } from "./types";
import { checkSharedSecret, sha, str, toDate } from "./util";

export const verifyTilda = (headers: Headers, url: URL, secret: string | undefined = process.env.TILDA_WEBHOOK_SECRET) => checkSharedSecret(secret, headers, url);

const SERVICE = new Set(["tranid", "formid", "formname", "COOKIES", "test", "secret", "account", "direction", "Direction", "Напрямок"]);

function utmFromCookies(cookies: string | undefined) {
  const out: Record<string, string> = {};
  if (!cookies) return out;
  const m = /TILDAUTM=([^;]+)/.exec(cookies);
  if (!m) return out;
  for (const part of decodeURIComponent(m[1]!).split("|||")) {
    const [k, v] = part.split("=");
    if (k && v) out[k.trim()] = v.trim();
  }
  return out;
}

export function parseTilda(fields: Record<string, string>): ParsedWebhook {
  if (fields.test === "test") return { externalEventId: `test:${Date.now()}`, eventType: "test", events: [{ kind: "ignored", reason: "tilda test" }] };
  const get = (...keys: string[]) => {
    for (const k of keys) for (const [fk, v] of Object.entries(fields)) if (fk.toLowerCase() === k.toLowerCase() && v) return v;
    return null;
  };
  const cookieUtm = utmFromCookies(fields.COOKIES);
  const utm = (k: string) => get(k) ?? cookieUtm[k] ?? null;
  const tranid = get("tranid") ?? sha(JSON.stringify(fields));
  const phone = get("phone", "Phone", "телефон", "Телефон");
  const email = get("email", "Email", "пошта");
  const name = get("name", "Name", "імʼя", "Імʼя", "имя");
  const rest: Record<string, string> = {};
  for (const [k, v] of Object.entries(fields)) if (!SERVICE.has(k) && !k.toLowerCase().startsWith("utm_") && v) rest[k] = v;
  const referral = {
    utmSource: utm("utm_source"), utmMedium: utm("utm_medium"), utmCampaign: utm("utm_campaign"),
    utmContent: utm("utm_content"), utmTerm: utm("utm_term"), adId: get("ad_id", "fbclid") ? str(get("ad_id")) : null,
  };
  return {
    externalEventId: `tilda:${tranid}`, eventType: "form",
    events: [{
      kind: "lead", provider: "tilda", platform: "site", accountExternalId: get("account") ?? "tilda", accountName: "Сайт (Tilda)",
      externalId: `tilda:${tranid}`, contact: { externalUserId: phone ?? email ?? `tilda:${tranid}`, name, phone, email },
      at: toDate(null), formName: get("formname"), fields: rest,
      referral: Object.values(referral).some(Boolean) ? referral : null,
      directionHint: get("direction", "Напрямок", "tour", "тур") ?? get("formname"),
    }],
  };
}
