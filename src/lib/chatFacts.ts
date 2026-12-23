/**
 * Що видно з тексту повідомлення без нейромережі (запис 133): чи чекає людина відповіді, чи надсилали їй ціну або дати,
 * які дати й скільки людей вона назвала. Лише чисті функції - їх перевіряють тести.
 */

const NOISE_WORDS = new Set(("дякую дякуємо дякуєм спасибі спасибо дяки дуже щиро вам вас тобі велике величезне ок окей okay ok добре гаразд супер клас класно чудово прекрасно " +
  "зрозуміло зрозумів зрозуміла зрозуміли поняла понял понятно ясно хорошо ага угу взаємно навзаєм гарного гарно приємного чудового дня вечора вечір день ранку тижня " +
  "і та й за інформацію інфо відповідь подумаю подумаємо обговорю обговоримо порадимось порадимося будемо буду думати на звʼязку зв'язку зв’язку вже отримала отримав отримали бачу " +
  "дивлюсь дивлюся подивлюсь подивлюся подивимось подивимося ознайомлюсь ознайомлюся ознайомимось thanks thank you thx спс пасиб мерсі merci благодарю всього найкращого доброго хорошого").split(" "));
/** «ок» і «дякую» самі по собі відповіді не чекають; а от «вам» чи «день» без подяки - уже щось інше */
const NOISE_CORE = /(дяку|спасиб|дяки|^ок$|okay|^ok$|окей|добре|гаразд|супер|клас|чудово|прекрасно|зрозум|понял|понятн|ясно|хорошо|^ага$|^угу$|взаємн|навзаєм|подума|обговор|порад|дивл|подив|ознайом|thank|thx|^спс$|пасиб|мерсі|merci|благодар|гарного|приємного|отримал|отримав|бачу)/iu;
const SERVICE = /(login|verification|confirmation|security) code|код (для )?(входу|підтвердження|подтверждения|авторизац)|never share your code|нікому не (кажіть|повідомляйте) (цей )?код/iu;

const words = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}'ʼ’]+/gu, " ").trim().split(" ").filter(Boolean);

/** Повідомлення клієнта, на яке не треба відповідати: подяка, «ок», смайлик, реакція, службовий код */
export function isNoise(m: { text: string | null; type?: string | null; story?: string | null; files?: number }): boolean {
  if (m.type === "reaction") return true;
  const text = (m.text ?? "").trim();
  if (!text) return m.story === "mention" || !m.files;
  if (SERVICE.test(text)) return true;
  if (text.includes("?")) return false;
  const w = words(text);
  if (!w.length) return true; // лише смайлики чи розділові знаки
  if (w.length > 12) return false;
  return w.every((x) => NOISE_WORDS.has(x)) && w.some((x) => NOISE_CORE.test(x));
}

const MONTHS: [RegExp, number][] = [
  [/^(січ(ень|ня|ні|нем)|январ[ьяе])$/u, 1], [/^(лют(ий|ого|ому|им)|феврал[ьяе])$/u, 2], [/^(берез(ень|ня|ні|нем)|март[ае]?)$/u, 3], [/^(квіт(ень|ня|ні|нем)|апрел[ьяе])$/u, 4],
  [/^(трав(ень|ня|ні|нем)|ма[йяе])$/u, 5], [/^(черв(ень|ня|ні|нем)|июн[ьяе])$/u, 6], [/^(лип(ень|ня|ні|нем)|июл[ьяе])$/u, 7], [/^(серп(ень|ня|ні|нем)|август[ае]?)$/u, 8],
  [/^(верес(ень|ня|ні|нем)|сентябр[ьяе])$/u, 9], [/^(жовт(ень|ня|ні|нем)|октябр[ьяе])$/u, 10], [/^(листопад[аі]?|ноябр[ьяе])$/u, 11], [/^(груд(ень|ня|ні|нем)|декабр[ьяе])$/u, 12],
];
const monthOf = (w: string) => MONTHS.find(([re]) => re.test(w))?.[1] ?? null;

export type DateHint = { day: number | null; month: number; year: number | null };

/** Дати з тексту: «28.12», «28-29 грудня», «у лютому». Місяць без числа - лише з прийменником, щоб не сплутати з іменем Марта */
export function datesIn(text: string | null | undefined): DateHint[] {
  const t = ` ${(text ?? "").toLowerCase()} `;
  const out: DateHint[] = [];
  const push = (day: number | null, month: number, year: string | undefined) => {
    if (month < 1 || month > 12 || (day != null && (day < 1 || day > 31))) return;
    const y = year ? Number(year.length === 2 ? `20${year}` : year) : null;
    out.push({ day, month, year: y && y > 2020 && y < 2100 ? y : null });
  };
  for (const m of t.matchAll(/(?<![\d.,:/])(\d{1,2})(?:\s?[-–—]\s?\d{1,2})?[./](\d{1,2})(?:[./](20\d{2}|\d{2}))?(?![\d:]|[.,/]\d)/gu)) push(Number(m[1]), Number(m[2]), m[3]);
  for (const m of t.matchAll(/(?<!\d)(\d{1,2})(?:\s?(?:-|–|—|по|до)\s?\d{1,2})?(?:-?(?:го|те))?\s+(\p{L}+)(?:\s+(20\d{2}))?/gu)) { const mo = monthOf(m[2]!); if (mo) push(Number(m[1]), mo, m[3]); }
  for (const m of t.matchAll(/(?:^|[^\p{L}])(?:в|у|на|з|із|про|за|початку|кінці|середині|наприкінці|початок|кінець)\s+(\p{L}+)(?:\s+(20\d{2}))?/gu)) { const mo = monthOf(m[1]!); if (mo) push(null, mo, m[2]); }
  return out;
}

export const mentionsNewYear = (text: string | null | undefined) => /новорічн|новогодн|нов(ий|ого|ому|ый)\s+(рік|рок|год)/iu.test(text ?? "");

const PRICE = /\d[\d\s.,]*\s?(€|eur\b|євро|евро|\$|usd\b)|[€$]\s?\d|(варт|ціна|ціни|коштує|стоимост|цена)[^\n?]{0,80}\d{3,}/iu;

/** Наше повідомлення з ціною або датами туру */
export const hasOffer = (text: string | null | undefined) => !!text && (PRICE.test(text) || datesIn(text).some((d) => d.day != null));

const NUM: Record<string, number> = {
  двоє: 2, двох: 2, двом: 2, вдвох: 2, удвох: 2, дві: 2, два: 2, двое: 2, вдвоем: 2, вдвоём: 2, троє: 3, трьох: 3, втрьох: 3, утрьох: 3, три: 3, трое: 3, трех: 3,
  четверо: 4, чотирьох: 4, вчотирьох: 4, чотири: 4, "п'ятеро": 5, "п'ятьох": 5, "п'ять": 5, шестеро: 6, шістьох: 6, шість: 6,
};
const N = `(\\d{1,2}|${Object.keys(NUM).sort((a, b) => b.length - a.length).join("|")})`;
const num = (s: string | undefined) => (s ? NUM[s] ?? (/^\d+$/.test(s) ? Number(s) : null) : null);
const B = "(?:^|[^\\p{L}\\p{N}])", E = "(?![\\p{L}\\p{N}])";
const ADULTS = new RegExp(`${B}${N}\\s*(?:дорослих|дорослі|взрослых)`, "u");
const PEOPLE = new RegExp(`${B}${N}\\s*(?:людин(?:и)?|людей|осіб|особи|чоловік(?![аоу]\\p{L})|человек|туристи|туристів)${E}`, "u");
const GROUP = new RegExp(`${B}(?:нас(?:\\s+буде)?|нам|буде(?:мо)?|їдемо|їхати|поїдемо|поїхати|летимо|полетіти|хочемо)\\s+(?:на\\s+)?${N}${E}(?!\\s*(?:дн|тиж|ноч|рок|годин|тур|варіант|євро|€))`, "u");
const TOGETHER = new RegExp(`${B}(вдвох|удвох|втрьох|утрьох|вчотирьох|вдвоем|вдвоём)${E}`, "u");
const FOR = new RegExp(`${B}(?:на|для)\\s+(двох|трьох|чотирьох|п'ятьох|шістьох)(?=\\s*(?:$|[?.,!)\\n]|люд|осіб|осо|будь|з\\s|і\\s|та\\s|в\\s|у\\s|на\\s))`, "u");
const WITH = new RegExp(`${B}(?:я|ми|їду|їдемо|їхати|поїду|поїдемо|поїхати|полетіти|хочемо|хочу)[^.!?\\n]{0,30}?\\s(?:з|із|зі|і|та)\\s+(?:моїм\\s+|моєю\\s+|своїм\\s+|своєю\\s+)?(чоловіком|чоловік|дружиною|дружина|подругою|подруга|другом|мамою|мама|татом|сестрою|братом|хлопцем|дівчиною|нареченим|нареченою)${E}`, "u");
const KIDS = new RegExp(`${B}${N}?\\s*(?:дітьми|дітей|діти|діток|детей|детьми)${E}`, "u");
const KID = new RegExp(`${B}(?:дитина|дитиною|дитини|ребенок|ребенком|ребёнок|сином|донькою|дочкою|син|донька)${E}`, "u");
const ALONE = new RegExp(`${B}(?:їду|їхатиму|поїду|їхати|поїхати|буду|полечу|хочу|я)\\s+(?:сама|сам|одна|один)${E}(?!\\s+(?:з|із|тур|раз|день))`, "u");

/** Скільки людей їде, зі слів клієнта; null - не сказано */
export function peopleIn(text: string | null | undefined): number | null {
  const t = (text ?? "").toLowerCase().replace(/[ʼ’`]/g, "'");
  if (!t) return null;
  const kids = num(KIDS.exec(t)?.[1]) ?? (KIDS.test(t) ? 2 : KID.test(t) ? 1 : 0);
  const ok = (n: number | null) => (n != null && n >= 1 && n <= 20 ? n : null);
  const adults = num(ADULTS.exec(t)?.[1]);
  if (adults) return ok(adults + kids);
  // «ціна на 1 людину» - питання про ціну, а не кількість
  const people = num(PEOPLE.exec(t)?.[1]);
  if (people && people > 1) return ok(people);
  const n = num(GROUP.exec(t)?.[1]) ?? num(TOGETHER.exec(t)?.[1]) ?? num(FOR.exec(t)?.[1]);
  if (n && n > 1) return ok(n);
  if (WITH.test(t)) return ok(2 + (/(сином|донькою|дочкою|дитиною|дітьми|дітей)/u.test(t) ? kids : 0));
  if (ALONE.test(t)) return 1;
  return null;
}
