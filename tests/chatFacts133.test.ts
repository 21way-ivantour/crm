import { describe, expect, it } from "vitest";
import { datesIn, hasOffer, isNoise, isRefusal, mentionsNewYear, peopleIn } from "../src/lib/chatFacts";

describe("Що видно з тексту повідомлення (запис 133)", () => {
  it("подяка і смайлики відповіді не чекають, запитання - чекає", () => {
    for (const t of ["Дякую", "Дякую!", "Дуже дякую 🙏", "ок", "Ок, дякую", "👍", "❤️❤️", "Добре, дякуємо за інформацію", "Дякую, подумаю", "Щиро дякую і гарного дня!", "Зрозуміло, дякую", "Супер", "...", "Дякую за відповідь"])
      expect(isNoise({ text: t }), t).toBe(true);
    for (const t of ["Скільки коштує?", "Дякую, а які дати?", "Добре, чекаю програму", "Так", "Ні, вже не актуально", "Доброго дня", "Добрий день", "Хочу на Мадейру", "+380501112233", "Програму", "Можна", "вам"])
      expect(isNoise({ text: t }), t).toBe(false);
    expect(isNoise({ text: "Login code: 12345. Do not give this code to anyone" })).toBe(true);
    expect(isNoise({ text: null, type: "reaction" })).toBe(true);
    expect(isNoise({ text: null, story: "mention", files: 1 })).toBe(true);
    expect(isNoise({ text: null, files: 1 })).toBe(false); // голосове чи фото може бути запитанням
  });

  it("відмова або «пізніше»", () => {
    for (const t of ["Дякую, але поки що ні🫶", "Ні, поки дякую за інформацію", "Нажаль в ці дати не можу", "Дякую, нажаль, я пасс", "На жаль, не зможу", "Наразі ні", "Поки не планую", "Іншим разом"]) expect(isRefusal(t), t).toBe(true);
    for (const t of ["Ні, вперше", "Не можу відкрити посилання", "А якщо в ці дати не можу?", "Ніколи не була в Ісландії", "Дякую", "Поки думаю", "Так, хочу", null]) expect(isRefusal(t), String(t)).toBe(false);
  });

  it("дати", () => {
    expect(datesIn("Їдемо 28.12")).toEqual([{ day: 28, month: 12, year: null }]);
    expect(datesIn("28.12.2026 - 04.01.2027").map((d) => [d.day, d.month, d.year])).toEqual([[28, 12, 2026], [4, 1, 2027]]);
    expect(datesIn("з 28-29 грудня")[0]).toMatchObject({ day: 28, month: 12 });
    expect(datesIn("а в лютому є?")).toEqual([{ day: null, month: 2, year: null }]);
    expect(datesIn("Мене звати Марта, телефон 050 123.45.67")).toEqual([]);
    expect(datesIn("Ціна 2.690 євро, о 18:30")).toEqual([]);
    expect(datesIn("в марте или 5 марта")).toHaveLength(2);
    expect(mentionsNewYear("Хочу дізнатися більше про новорічну подорож")).toBe(true);
    expect(mentionsNewYear("на Новий рік")).toBe(true);
  });

  it("ціна або дати в нашому повідомленні", () => {
    for (const t of ["Вартість туру 2690 €", "Ціна - 3 200 євро з людини", "Тур 28.12 - 04.01", "Виїзд 12 лютого, 8 днів"]) expect(hasOffer(t), t).toBe(true);
    for (const t of ["Вітаю! Підкажіть, будь ласка, скільки вас?", "Надіслала програму", "Телефон 380501112233", null]) expect(hasOffer(t), String(t)).toBe(false);
  });

  it("скільки людей", () => {
    const cases: [string, number | null][] = [
      ["нас двоє", 2], ["Нас буде четверо", 4], ["2 дорослих і 1 дитина", 3], ["двоє дорослих і двоє дітей", 4], ["хочемо поїхати вдвох", 2], ["ціна на двох?", 2], ["Нас 3", 3],
      ["я з чоловіком", 2], ["ми з чоловіком і дитиною", 3], ["їду сама", 1], ["5 людей", 5], ["для 2 осіб", 2], ["я з подругою хочемо", 2],
      ["Скільки коштує на 1 людину?", null], ["Скільки коштує?", null], ["Дякую вам двом", null], ["10 днів", null], ["нам 2 тижні зручно", null], ["Чоловік не проти", null], ["на двох островах", null], ["скільки буде на двох в лютому", 2],
    ];
    for (const [t, n] of cases) expect(peopleIn(t), t).toBe(n);
  });
});
