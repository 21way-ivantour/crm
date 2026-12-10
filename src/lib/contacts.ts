import { parsePhoneNumberFromString } from "libphonenumber-js";

/** Нормалізує телефон у формат E.164 (+380...). Без коду країни вважаємо Україну. */
export function normalizePhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[^\d+]/g, "");
  if (cleaned.replace(/\D/g, "").length < 9) return null;
  const withPlus = cleaned.startsWith("+") ? cleaned : cleaned.startsWith("00") ? "+" + cleaned.slice(2) : cleaned;
  const p = parsePhoneNumberFromString(withPlus, "UA");
  return p && p.isValid() ? p.number : null;
}

export function normalizeEmail(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const e = raw.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : null;
}

export function normalizeUsername(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const u = raw.trim().replace(/^@/, "").toLowerCase();
  return u || null;
}

/** Знаходить телефони та email у тексті повідомлення (для підказок склейки) */
export function extractContacts(text: string | null | undefined): { phones: string[]; emails: string[] } {
  if (!text) return { phones: [], emails: [] };
  const phones = new Set<string>();
  for (const m of text.matchAll(/(?:\+|00)?\d[\d\s().-]{8,17}\d/g)) {
    const n = normalizePhone(m[0]);
    if (n) phones.add(n);
  }
  const emails = new Set<string>();
  for (const m of text.matchAll(/[^\s@<>()]+@[^\s@<>()]+\.[a-z]{2,}/gi)) {
    const n = normalizeEmail(m[0]);
    if (n) emails.add(n);
  }
  return { phones: [...phones], emails: [...emails] };
}
