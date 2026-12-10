/**
 * Демо-дані ТІЛЬКИ для тестової копії: кілька клієнтів з перепискою в різних месенджерах,
 * рекламні переходи, підписка, заявка з сайту, дубль для склейки, угоди на різних етапах.
 * Йдуть через ті самі функції, що й справжні вебхуки, тож показують реальну поведінку системи.
 * У робочій копії не запускається (перевірка в scripts/seed.ts).
 */
import { and, eq, sql } from "drizzle-orm";
import { schema, type Executor } from "../db/client";
import type { AccountRef, ContactInfo, NormalizedEvent } from "../connectors/types";
import { applyEvent } from "./ingest";
import { moveDeal, updateDeal } from "./deals";
import { SYSTEM } from "./audit";

const IG: AccountRef = { provider: "zernio", platform: "instagram", accountExternalId: "demo-ig-1", accountName: "Демо · Instagram ivantour.blog" };
const IG2: AccountRef = { provider: "zernio", platform: "instagram", accountExternalId: "demo-ig-2", accountName: "Демо · Instagram 21way" };
const FB: AccountRef = { provider: "zernio", platform: "messenger", accountExternalId: "demo-fb-1", accountName: "Демо · Facebook" };
const WA: AccountRef = { provider: "zernio", platform: "whatsapp", accountExternalId: "demo-wa-1", accountName: "Демо · WhatsApp" };
const TG: AccountRef = { provider: "unipile", platform: "telegram", accountExternalId: "demo-tg-1", accountName: "Демо · Telegram Олена" };
const SITE: AccountRef = { provider: "tilda", platform: "site", accountExternalId: "demo-site", accountName: "Демо · Сайт" };

type Line = [minutesAgo: number, dir: "in" | "out" | "bot", text: string];

export async function seedDemo(ex: Executor, now = new Date()) {
  const at = (minAgo: number) => new Date(now.getTime() - minAgo * 60_000);
  let n = 0;
  async function chat(acc: AccountRef, contact: ContactInfo, lines: Line[], referral?: Record<string, string>) {
    let clientId: string | null = null;
    let dealId: string | null = null;
    const firstIn = lines.findIndex((l) => l[1] === "in");
    for (const [i, [ago, dir, text]] of lines.entries()) {
      const ev: NormalizedEvent = {
        ...acc, kind: "message", conversationExternalId: `demo-${acc.accountExternalId}-${contact.externalUserId}`, conversationKind: "direct", contact,
        message: {
          externalId: `demo-${++n}`, direction: dir === "in" ? "in" : "out", senderType: dir === "in" ? "client" : dir === "bot" ? "automation" : "native_app",
          text, sentAt: at(ago), attachments: [],
        },
        referral: i === firstIn && referral ? referral : null,
      };
      const r = await applyEvent(ex, ev);
      clientId = r.clientId ?? clientId;
      dealId = r.dealId ?? dealId;
    }
    return { clientId, dealId };
  }
  const stage = async (code: string) => {
    const [s] = await ex.select({ id: schema.stages.id }).from(schema.stages).innerJoin(schema.pipelines, eq(schema.pipelines.id, schema.stages.pipelineId))
      .where(and(eq(schema.pipelines.code, "main"), eq(schema.stages.code, code)));
    return s!.id;
  };
  const dep = async (code: string) => (await ex.query.departures.findFirst({ where: eq(schema.departures.code, code) }));
  const adRef = (aud: string, dir: string, ad: string) => ({
    adId: `demo-ad-${ad}`, adTitle: ad, source: "ADS", campaignName: `${aud} | ${dir} | UA`, adsetName: `${aud} | ${dir} | UA`, adName: ad,
  });

  // 1. Холодна реклама Ісландії, чекає відповіді
  await chat(IG, { externalUserId: "demo-u1", username: "olha.travels", displayName: "Ольга Коваленко" }, [
    [96, "in", "Добрий день! Скільки коштує тур на північне сяйво в березні?"],
    [95, "bot", "Вітаємо! Дякуємо за інтерес до туру в Ісландію. Менеджер напише вам найближчим часом."],
    [40, "in", "І чи є ще місця на 7 березня?"],
  ], adRef("COLD", "Ісландія (Сяйво)", "Сяйво відео 1"));

  // 2. Ретаргет, менеджер відповів з телефону → В роботі; напрямок і виїзд
  const c2 = await chat(IG, { externalUserId: "demo-u2", username: "andrii_mel", displayName: "Андрій Мельник" }, [
    [60 * 26, "in", "Привіт, цікавить Японія на сакури"],
    [60 * 25, "out", "Вітаю, Андрію! Виїзд 22-31 березня, 3390 €. Надіслати програму?"],
    [60 * 24, "in", "Так, будь ласка. Ми будемо вдвох з дружиною"],
    [60 * 23, "out", "Надіслав. Якщо зручно, перейдемо в Telegram - там швидше"],
  ], adRef("RT", "Японія Сакури", "Сакура карусель"));
  if (c2.dealId) {
    const d = await dep("13");
    await updateDeal(ex, SYSTEM, c2.dealId, { amountEur: "6780", departureId: d?.id ?? null });
    await moveDeal(ex, SYSTEM, c2.dealId, await stage("qualification"), { reason: "demo" });
  }

  // 3. Та сама людина в Telegram з тим самим телефоном → підказка дубля
  await chat(TG, { externalUserId: "demo-tg-u2", username: "andrii_m", displayName: "Андрій М.", phone: "+380671112233" }, [
    [60 * 22, "out", "Андрію, це Олена з 21° WAY, продовжимо тут 🙂"],
    [60 * 21, "in", "Добре! Мій номер для договору +380671112233"],
  ]);
  await chat(WA, { externalUserId: "380671112233", displayName: "Andrii Melnyk", phone: "+380671112233" }, [
    [60 * 20, "in", "Andrii here, sending passport photos later"],
  ]);
  // Той самий Андрій пише номер в Instagram → система пропонує обʼєднати картки (сама не склеює: телефон з тексту - слабка ознака)
  await chat(IG, { externalUserId: "demo-u2", username: "andrii_mel", displayName: "Андрій Мельник" }, [
    [60 * 19, "in", "Запишіть мій номер: +380671112233"],
  ]);

  // 4. Підписка через ChatPlace без повідомлення
  await applyEvent(ex, { ...IG2, kind: "subscription", contact: { externalUserId: "demo-u4", username: "iryna.photo", displayName: "Ірина" }, at: at(180), trigger: "Коментар «ТУР»" });

  // 5. Заявка з сайту
  await applyEvent(ex, {
    ...SITE, kind: "lead", externalId: "demo-lead-1", contact: { externalUserId: "demo-l1", name: "Марина Бондар", phone: "+380503334455", email: "maryna@example.com" },
    at: at(300), formName: "Перу 2027", fields: { "Кількість": "2", "Коментар": "Цікавить травень" }, directionHint: "Перу",
    referral: { utmSource: "facebook", utmCampaign: "peru_may" },
  });

  // 6. Facebook, успішна угода (купив)
  const c6 = await chat(FB, { externalUserId: "demo-u6", displayName: "Сергій Ткаченко" }, [
    [60 * 24 * 6, "in", "Добрий день, хочу на Мадейру з Азорами"],
    [60 * 24 * 6 - 30, "out", "Вітаю! Наступний виїзд восени, програму надсилаю"],
    [60 * 24 * 5, "in", "Беремо, оплатив аванс"],
    [60 * 24 * 5 - 10, "out", "Дякуємо! Аванс отримали, договір надіслали"],
  ], adRef("LAL", "Мадейра + Азори", "Мадейра фото"));
  if (c6.dealId) {
    await updateDeal(ex, SYSTEM, c6.dealId, { amountEur: "1790" });
    await moveDeal(ex, SYSTEM, c6.dealId, await stage("booking"), { reason: "demo" });
    await moveDeal(ex, SYSTEM, c6.dealId, await stage("won"), { reason: "demo" });
  }

  // 7. Відмова з причиною
  const c7 = await chat(WA, { externalUserId: "380992223344", displayName: "Наталія", phone: "+380992223344" }, [
    [60 * 24 * 3, "in", "Скільки коштує Перу?"],
    [60 * 24 * 3 - 20, "out", "2600 € за людину, аванс 600 €"],
    [60 * 24 * 2, "in", "Дякую, поки дорого для нас"],
  ]);
  if (c7.dealId) await moveDeal(ex, { userId: null }, c7.dealId, await stage("lost"), { reason: "demo", lostReason: "Дорого" });

  // 8. Органіка, фоллоуап
  const c8 = await chat(IG2, { externalUserId: "demo-u8", username: "max.k", displayName: "Максим Кравець" }, [
    [60 * 30, "in", "Привіт! Бачив сторіс про китів, коли наступний тур?"],
    [60 * 29, "out", "Привіт! 2-8 та 9-15 травня, 1790 €"],
  ]);
  if (c8.dealId) await moveDeal(ex, SYSTEM, c8.dealId, await stage("followup"), { reason: "demo" });

  // Частину повідомлень вважаємо прочитаними, щоб лічильники виглядали реалістично
  await ex.update(schema.conversations).set({ unreadCount: 0 }).where(sql`${schema.conversations.lastOutboundAt} is not null and ${schema.conversations.lastOutboundAt} >= ${schema.conversations.lastInboundAt}`);
  return { messages: n };
}
