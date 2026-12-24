/**
 * Країна напрямку (запис 133): «Ісландія (Кити)», «Велика Ісландія», «Ісландія Новий Рік» і воронка Kommo «Тур_Ісландія» - одна країна.
 * Напрямки, яких тут немає, збігаються за назвою без уточнень у дужках.
 */
const ROOTS: [string, RegExp][] = [
  ["iceland", /ісланд|исланд|iceland/iu], ["madeira", /мадейр|мадейра|madeira/iu], ["azores", /азор|azores/iu], ["peru", /(^|[^\p{L}])перу($|[^\p{L}])|peru/iu],
  ["japan", /япон|japan/iu], ["mauritius", /маврик|mauritius/iu], ["south_africa", /південн\p{L}* африк|южн\p{L}* африк|(^|[^\p{L}])(пар|юар)($|[^\p{L}])|south ?africa/iu],
  ["new_zealand", /зеланд|zealand/iu], ["georgia", /груз[іи]|georgia/iu], ["balearic", /балеар|баліар|balearic/iu], ["norway", /норвег|norway/iu], ["ireland", /ірланд|ирланд|ireland/iu],
];

/**
 * Тури з власною назвою (запис 139): окремий напрямок, хоча країна та сама. «Жіночий ретрит на Мадейрі з Оленою Шоптенко» - це не «Мадейра»:
 * у фільтрах, заїздах і «Кого запросити» вони не змішуються. direction - код напрямку.
 */
export const NAMED_TOURS = [
  { key: "shoptenko", direction: "madeira_shoptenko", country: "madeira", re: /шоптенк|shoptenko|dancep[yу]|ретрит\p{L}*\s+на\s+мадейр/iu },
] as const;
export type NamedTour = (typeof NAMED_TOURS)[number];
export const namedTour = (text: string | null | undefined): NamedTour | null => (text ? NAMED_TOURS.find((t) => t.re.test(text)) ?? null : null);

/** Країни, названі в тексті або назві напрямку; тур з власною назвою замінює свою країну */
export function countriesIn(text: string | null | undefined): string[] {
  if (!text) return [];
  const tour = namedTour(text);
  const found = ROOTS.filter(([, re]) => re.test(text)).map(([k]) => k);
  return tour ? [tour.key, ...found.filter((k) => k !== tour.country)] : found;
}

/** «Доломіти (легкий)» і «Доломіти Новий Рік» - одне місце */
const base = (s: string) => s.toLowerCase().replace(/^тур[_\s]+/u, "").replace(/\(.*?\)|новий рік|[_«»"]/giu, " ").replace(/\s+/g, " ").trim();

export function sameCountry(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  if (base(a) === base(b)) return true;
  const x = countriesIn(a);
  return countriesIn(b).some((k) => x.includes(k));
}
