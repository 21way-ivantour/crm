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
  return new Intl.NumberFormat("uk-UA", { style: "currency", currency: "EUR", maximumFractionDigits: 0 }).format(Number(v));
}

export function minutes(m: number | null | undefined): string {
  if (m == null) return "—";
  if (m < 60) return `${m} хв`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h} год ${m % 60} хв` : `${Math.floor(h / 24)} дн ${h % 24} год`;
}

const PALETTE = ["#e11d48", "#7c3aed", "#2563eb", "#0891b2", "#059669", "#ca8a04", "#ea580c", "#db2777", "#4f46e5", "#0f766e"];
export function colorFor(s: string): string {
  let h = 0;
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length]!;
}
export function initials(name: string | null | undefined): string {
  const parts = (name ?? "?").replace(/^@/, "").trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "?") + (parts[1]?.[0] ?? "")).toUpperCase();
}
