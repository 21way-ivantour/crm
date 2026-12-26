/** Назва папки в архіві Instagram: справжній нік чи транслітероване імʼя (запис 129) */
const MAP: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "h", ґ: "g", д: "d", е: "e", є: "ie", ж: "zh", з: "z", и: "y", і: "i", ї: "i", й: "i", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t",
  у: "u", ф: "f", х: "kh", ц: "ts", ч: "ch", ш: "sh", щ: "shch", ь: "", ъ: "", ы: "y", э: "e", ю: "iu", я: "ia", ё: "e",
};

export const nickKey = (u: string | null | undefined) => (u ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

/** Кирилиця латиницею, без наголосів і діакритики */
export const translit = (s: string) => [...s.toLowerCase().normalize("NFKC")].map((c) => MAP[c] ?? c).join("").normalize("NFD");

/** Приголосний кістяк: різні системи транслітерації («Юлія» → yuliya / iuliia, «г» → g / h) дають однаковий результат */
export const skeleton = (s: string) => translit(s)
  .replace(/[^a-z0-9]/g, "").replace(/ts/g, "c").replace(/[aeiouyjhg]/g, "").replace(/[cq]/g, "k").replace(/w/g, "v").replace(/(.)\1+/g, "$1");

/** Нік, яким людина підписана замість імені («andrew.jack_11») */
const isNick = (s: string) => /^[a-z0-9._]{3,30}$/.test(s) && /[0-9._]/.test(s);

/** true - папка названа імʼям людини, а не ніком: як ключ її використовувати не можна */
export function looksLikeName(folder: string | null | undefined, name: string | null | undefined): boolean {
  if (!folder) return true;
  if (!name || name === "Користувач Instagram") return false;
  if (isNick(name.trim())) return false;
  const f = skeleton(folder), n = skeleton(name);
  if (!f || !n) return true;
  return f === n || (f.length >= 3 && n.startsWith(f));
}
