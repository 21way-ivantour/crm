/** Підстановки у швидких відповідях (запис 133): дані беруться з обраного заїзду в момент вставки */
export const QUICK_KEYS = ["імʼя", "напрямок", "дати", "ціна", "аванс", "місця"] as const;
export type QuickKey = (typeof QUICK_KEYS)[number];
export type QuickValues = Partial<Record<QuickKey, string | null>>;

const MONTHS = ["січня", "лютого", "березня", "квітня", "травня", "червня", "липня", "серпня", "вересня", "жовтня", "листопада", "грудня"];
const TOKEN = /\{\s*([^{}]{2,20}?)\s*\}/gu;
const norm = (s: string) => s.toLowerCase().replace(/['’`]/g, "ʼ");

/** «28 грудня - 4 січня», «3-10 лютого» */
export function tourDates(start: string | null | undefined, end: string | null | undefined): string | null {
  if (!start) return null;
  const [, m1, d1] = start.split("-").map(Number) as [number, number, number];
  if (!end || end === start) return `${d1} ${MONTHS[m1 - 1]}`;
  const [, m2, d2] = end.split("-").map(Number) as [number, number, number];
  return m1 === m2 ? `${d1}-${d2} ${MONTHS[m2 - 1]}` : `${d1} ${MONTHS[m1 - 1]} - ${d2} ${MONTHS[m2 - 1]}`;
}

export function seatsText(free: number | null | undefined): string | null {
  if (free == null) return null;
  if (free <= 0) return "вільних місць немає";
  const t = free % 10, h = free % 100;
  return h > 10 && h < 20 ? `вільно ${free} місць` : t === 1 ? `вільне ${free} місце` : t >= 2 && t <= 4 ? `вільно ${free} місця` : `вільно ${free} місць`;
}

export const money = (v: string | number | null | undefined) => (v == null || v === "" || !Number(v) ? null : `${String(Math.round(Number(v))).replace(/\B(?=(\d{3})+$)/g, " ")} €`);

/** Імʼя для звертання: з картки або перше слово імені в месенджері, якщо воно схоже на імʼя, а не на нік */
export function callName(firstName: string | null | undefined, displayName: string | null | undefined): string | null {
  const w = (firstName ?? "").trim() || (displayName ?? "").trim().split(/\s+/)[0] || "";
  return /^\p{Lu}\p{Ll}+(?:[-ʼ'’]\p{L}+)?$/u.test(w) ? w : null;
}

/** Підставляє дані; без імені звертання просто зникає. missing - чого не вистачає (заїзд не обрано або в ньому немає ціни) */
export function fillTemplate(text: string, values: QuickValues): { text: string; missing: string[] } {
  let t = text;
  if (!values["імʼя"]) {
    t = t.replace(/\{\s*ім[ʼ'’`]я\s*\}\s*[,!]?\s*(\p{L}?)/giu, (_, next: string, at: number, all: string) => (/(^|[.!?\n]\s*)$/u.test(all.slice(0, at)) ? next.toUpperCase() : next));
  }
  const missing = new Set<string>();
  t = t.replace(TOKEN, (all, key: string) => {
    const k = QUICK_KEYS.find((x) => x === norm(key));
    if (!k) return all;
    const v = values[k];
    if (v) return v;
    missing.add(`{${k}}`);
    return `{${k}}`;
  });
  return { text: t, missing: [...missing] };
}

/** Незаповнені підстановки в тексті, який збираються надіслати */
export const emptySlots = (text: string): string[] => [...text.matchAll(TOKEN)].filter((m) => (QUICK_KEYS as readonly string[]).includes(norm(m[1]!))).map((m) => m[0]);
