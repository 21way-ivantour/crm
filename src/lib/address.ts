/** Адреси CRM (запис 148). До 25.12.2026 та сама CRM працювала на test-crm: на неї ще ведуть надіслані клієнтам гайди */
export const OLD_HOST = "test-crm.21way.com.ua";

export const appBase = () => (process.env.APP_URL ?? "").replace(/\/$/, "");

/** Адреса нашого вебхука на колишньому домені → та сама на основному; чужі адреси й уже перенесені - null */
export function movedWebhookUrl(url: unknown, path: string, base = appBase()): string | null {
  if (typeof url !== "string" || !base || !URL.canParse(url)) return null;
  const u = new URL(url);
  if (u.host !== OLD_HOST || u.pathname !== path || new URL(base).host === OLD_HOST) return null;
  return `${base}${path}${u.search}`;
}
