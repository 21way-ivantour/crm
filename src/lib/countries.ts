/**
 * Країна напрямку (запис 133): «Ісландія (Кити)», «Велика Ісландія», «Ісландія Новий Рік» і воронка Kommo «Тур_Ісландія» - одна країна.
 * Напрямки, яких тут немає, збігаються за назвою без уточнень у дужках.
 */
const ROOTS: [string, RegExp][] = [
  ["iceland", /ісланд|исланд|iceland/iu], ["madeira", /мадейр|мадейра|madeira/iu], ["azores", /азор|azores/iu], ["peru", /(^|[^\p{L}])перу($|[^\p{L}])|peru/iu],
  ["japan", /япон|japan/iu], ["mauritius", /маврик|mauritius/iu], ["south_africa", /південн\p{L}* африк|южн\p{L}* африк|(^|[^\p{L}])(пар|юар)($|[^\p{L}])|south ?africa/iu],
  ["new_zealand", /зеланд|zealand/iu], ["georgia", /груз[іи]|georgia/iu], ["balearic", /балеар|баліар|balearic/iu], ["norway", /норвег|norway/iu], ["ireland", /ірланд|ирланд|ireland/iu],
];

/** Країни, названі в тексті або назві напрямку */
export const countriesIn = (text: string | null | undefined): string[] => (text ? ROOTS.filter(([, re]) => re.test(text)).map(([k]) => k) : []);

/** «Доломіти (легкий)» і «Доломіти Новий Рік» - одне місце */
const base = (s: string) => s.toLowerCase().replace(/^тур[_\s]+/u, "").replace(/\(.*?\)|новий рік|[_«»"]/giu, " ").replace(/\s+/g, " ").trim();

export function sameCountry(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  if (base(a) === base(b)) return true;
  const x = countriesIn(a);
  return countriesIn(b).some((k) => x.includes(k));
}
