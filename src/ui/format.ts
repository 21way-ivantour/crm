const tz = undefined; // часовий пояс браузера користувача

export function timeShort(v: string | Date | null | undefined): string {
  if (!v) return "";
  const d = new Date(v);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return d.toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit", timeZone: tz });
  const diffDays = (now.getTime() - d.getTime()) / 86400000;
  if (diffDays < 6) return d.toLocaleDateString("uk-UA", { weekday: "short", timeZone: tz });
  return d.toLocaleDateString("uk-UA", { day: "numeric", month: "short", timeZone: tz });
}

export function dateTime(v: string | Date | null | undefined): string {
  if (!v) return "—";
  return new Date(v).toLocaleString("uk-UA", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: tz });
}

export function dayLabel(v: string | Date): string {
  const d = new Date(v);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return "Сьогодні";
  const y = new Date(now.getTime() - 86400000);
  if (d.toDateString() === y.toDateString()) return "Вчора";
  return d.toLocaleDateString("uk-UA", { day: "numeric", month: "long", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric" });
}

export function eur(v: string | number | null | undefined): string {
  if (v == null || v === "") return "—";
  return `${new Intl.NumberFormat("uk-UA", { maximumFractionDigits: 0 }).format(Number(v))}\u00a0€`;
}

const CUR_SIGN: Record<string, string> = { USD: "$", EUR: "€", UAH: "₴", GBP: "£", PLN: "zł" };
/** Гроші реклами - у валюті кабінету, як у Meta (запис 111): $1 234 або $1,37 для дрібних сум */
export function adMoney(v: string | number | null | undefined, currency = "USD"): string {
  if (v == null || v === "") return "—";
  const n = Number(v);
  const s = new Intl.NumberFormat("uk-UA", { maximumFractionDigits: Math.abs(n) < 100 ? 2 : 0, minimumFractionDigits: Math.abs(n) < 100 && n % 1 ? 2 : 0 }).format(n);
  const sign = CUR_SIGN[currency.toUpperCase()];
  return sign ? `${sign}${s}` : `${s} ${currency}`;
}

/** Цілі числа з пробілами тисяч: 12 345 */
export const num = (v: number | null | undefined) => (v == null ? "—" : new Intl.NumberFormat("uk-UA").format(v));

/** Дробове число з комою, як у решті інтерфейсу: 1,40 */
export const dec = (v: number, digits = 1) => new Intl.NumberFormat("uk-UA", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(v);

/** Відсоток: менше 10 - з одним знаком (0,3%), більше - цілий (36%) */
export const percent = (v: number | null | undefined) => (v == null ? "—" : `${v !== 0 && Math.abs(v) < 10 ? dec(v) : num(Math.round(v))}%`);
/** Частка a від b у відсотках; коли частина більша за ціле - це не конверсія, а збіг даних, тому прочерк */
export const pct = (a: number, b: number) => (b && a <= b ? percent((a / b) * 100) : "—");

export function minutes(m: number | null | undefined): string {
  if (m == null) return "—";
  if (m < 60) return `${m} хв`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h} год ${m % 60} хв` : `${Math.floor(h / 24)} дн ${h % 24} год`;
}

/** Спокійні тони для людей без фото: світлий фон і темний текст того ж кольору */
const TONES: [string, string][] = [
  ["#e3f0ee", "#00524c"], ["#e8ecf7", "#33457f"], ["#f8e9ed", "#8a2f47"], ["#efe9f6", "#5b3c8a"],
  ["#fbeee0", "#8a4b12"], ["#e8f1e3", "#37662a"], ["#e2eff5", "#1f5a75"], ["#f1ece3", "#6b5433"],
];
export function toneFor(s: string): { background: string; color: string } {
  let h = 0;
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const [background, color] = TONES[h % TONES.length]!;
  return { background, color };
}
export function initials(name: string | null | undefined): string {
  const parts = (name ?? "?").replace(/^@/, "").trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "?") + (parts[1]?.[0] ?? "")).toUpperCase();
}

/** 1 день, 2 дні, 5 днів */
export const daysWord = (n: number) => `${num(n)} ${n % 10 === 1 && n % 100 !== 11 ? "день" : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? "дні" : "днів"}`;
