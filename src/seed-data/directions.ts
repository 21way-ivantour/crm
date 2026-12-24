/**
 * Напрямки з довідника таблиці бронювань. aliases - як напрямок пишуть у назвах реклами
 * (кампанія/група/оголошення). Список варіантів - [непроверено], доповнити під реальні назви кампаній.
 */
export const DIRECTIONS: { code: string; name: string; aliases: string[] }[] = [
  { code: "iceland_aurora", name: "Ісландія (Сяйво)", aliases: ["сяйво", "aurora", "iceland aurora", "ісландія сяйво"] },
  { code: "iceland_whales", name: "Ісландія (Кити)", aliases: ["кити", "whales", "iceland whales"] },
  { code: "iceland_big", name: "Велика Ісландія", aliases: ["велика ісландія", "big iceland"] },
  { code: "iceland", name: "Ісландія", aliases: ["ісландія", "исландия", "iceland"] },
  { code: "madeira_azores", name: "Мадейра + Азори", aliases: ["мадейра+азори", "мадейра + азори", "madeira+azores"] },
  { code: "madeira", name: "Мадейра", aliases: ["мадейра", "madeira"] },
  { code: "madeira_shoptenko", name: "Мадейра з Оленою Шоптенко", aliases: ["жіночий ретрит на мадейрі", "ретрит на мадейрі", "олена шоптенко", "шоптенко", "shoptenko", "dancepy"] },
  { code: "azores", name: "Азори", aliases: ["азори", "азоры", "azores", "azory"] },
  { code: "peru", name: "Перу", aliases: ["перу", "peru"] },
  { code: "japan_maples", name: "Японія Клени", aliases: ["клени", "momiji", "japan autumn"] },
  { code: "japan_sakura", name: "Японія Сакури", aliases: ["сакури", "сакура", "sakura"] },
  { code: "japan", name: "Японія", aliases: ["японія", "япония", "japan"] },
  { code: "mauritius", name: "Маврикій", aliases: ["маврикій", "маврикий", "mauritius"] },
  { code: "south_africa", name: "Південна Африка", aliases: ["південна африка", "юар", "пар", "south africa", "southafrica"] },
  { code: "new_zealand", name: "Нова Зеландія", aliases: ["нова зеландія", "новая зеландия", "new zealand", "newzealand"] },
  { code: "georgia_ski", name: "Грузія Лижі", aliases: ["грузія", "лижі", "georgia", "ski"] },
  { code: "balearic_yacht", name: "Баліари (Яхтінг)", aliases: ["баліари", "балеары", "яхтінг", "yacht", "balearic"] },
  { code: "norway", name: "Норвегія", aliases: ["норвегія", "норвегия", "norway"] },
  { code: "ireland", name: "Ірландія", aliases: ["ірландія", "ирландия", "ireland"] },
];

/** Відповідність назви напрямку в таблиці коду */
export const directionCodeByName = (name: string) => DIRECTIONS.find((d) => d.name === name)?.code;
