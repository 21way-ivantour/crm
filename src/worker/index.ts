/**
 * Фоновий обробник (окремий процес/контейнер): вхідні події, черга відправки, файли, автоматичні задачі.
 * Запуск: npm run worker
 */
import { db, sqlClient } from "../db/client";
import { dropExpiredSessions } from "../domain/auth";
import { processPending } from "../domain/events";
import { sendQueued } from "../domain/outbound";
import { generateAutoTasks } from "../domain/tasks";
import { downloadPendingAttachments } from "./attachments";
import { closeFinishedTasks, runPaymentReminders, runProductAutomation } from "../domain/automation";
import { enrichZernioProfiles } from "../domain/enrich";
import { runHistoryBackfill, runRecentChats, runSyncJobs } from "../domain/history";
import { runAdSpendSync, runAdSync } from "../domain/ads";
import { refreshSpendRate } from "../domain/marketing";
import { runBookingSheet } from "../domain/bookingSheet";
import { runRefresh } from "../domain/refresh";
import { runPreviewCache } from "../domain/previews";
import { runAutoSetup } from "../domain/autosetup";
import { runArchiveImport } from "../domain/igArchive";
import { runKommoImport, runKommoNameMatch } from "../domain/kommo";
import { archiveSplitDone, linkArchive, runArchiveSplit } from "../domain/archiveLinks";
import { autoLinkClients } from "../domain/autolink";
import { fixFirstContact } from "../domain/firstContact";
import { runKommoPeople } from "../domain/kommoPeople";
import { runMissedMailings } from "../domain/ingest";
import { runOldMailings } from "../domain/mailing";
import { dedupeConversations, dedupeRecent } from "../domain/dedupe";
import { measureDuplicates } from "../domain/dupStats";
import { foldKommoDeals } from "../domain/dealDups";
import { splitNamesakes } from "../domain/namesakes";
import { runCtaBackfill, runDirectionBackfill } from "../domain/cta";
import { runTourBackfill } from "../domain/tours";
import { runSignals, runSleeping } from "../domain/signals";
import { runTelegramTwins } from "../domain/telegramTwins";
import { runBookingMatches } from "../domain/bookingMatch";

let stopping = false;
/** Архів ще має що звʼязувати - не чекаємо наступних 10 хвилин */
let archiveMore = false;
/** Порція «Сплячих» була повна - продовжуємо одразу */
let asleepMore = false;
/** Відколи ще не перевіряли нові повідомлення на копії */
let dupSince = new Date(Date.now() - 3600_000);
let splitting = false;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function tick(n: number) {
  const events = await processPending(100);
  const sent = await sendQueued(20);
  const files = await downloadPendingAttachments(10);
  if (n % 30 === 0) await generateAutoTasks(db);
  // Оплату внесли або тур завершився - задача про це закривається сама (запис 151)
  if (n % 30 === 10) await closeFinishedTasks(db).catch((e) => console.error("Закриття задач:", e));
  // Профілі Instagram/Facebook/WhatsApp (імʼя, @нік, аватарка) - приблизно раз на хвилину невеликими порціями
  if (n % 20 === 5) await enrichZernioProfiles(10).catch((e) => console.error("Профілі Zernio:", e));
  // Минула переписка і реклама нових розмов (записи 39-41) та повне завантаження історії акаунта (запис 40)
  let history = 0;
  if (n % 2 === 1) history += await runHistoryBackfill(4).catch((e) => { console.error("Догрузка історії:", e); return 0; });
  if (n % 5 === 2) history += await runSyncJobs().catch((e) => { console.error("Завантаження історії акаунта:", e); return 0; });
  // Свіжі чати всіх акаунтів - приблизно раз на 3-5 хв (запис 89)
  if (n % 100 === 60) history += await runRecentChats().catch((e) => { console.error("Свіжі чати:", e); return 0; });
  // Імпорт архіву Instagram (запис 42) - порціями по 15 розмов
  if (n % 2 === 0) history += await runArchiveImport(15).catch((e) => { console.error("Імпорт архіву Instagram:", e); return 0; });
  // Ретро-дані з Kommo (записи 69, 70) - сторінка з 250 угод приблизно раз на 10 секунд
  if (n % 5 === 4) history += await runKommoImport().catch((e) => { console.error("Імпорт Kommo:", e); return 0; });
  // Автозвʼязка карток (запис 62): таблиця / Kommo ↔ переписка - приблизно раз на 10 хвилин
  if (n % 300 === 15) await autoLinkClients(db).then((r) => { if (r.merged) console.log("Автозвʼязка:", r); }).catch((e) => console.error("Автозвʼязка:", e));
  // Свої контакти (запис 129): архів Instagram і всі воронки Kommo ↔ живі чати. Спершу розділяємо людей, склеєних в архіві за імʼям
  if (n % 3 === 1) history += await runArchiveSplit().catch((e) => { console.error("Архів Instagram, розділення:", e); return 0; });
  if (await archiveSplitDone(db)) {
    if (n % 3 === 2) history += await runKommoPeople().catch((e) => { console.error("Люди з Kommo:", (e as Error).message); return 0; });
    if (archiveMore || n % 300 === 135 || n === 40) {
      await linkArchive(db).then((r) => { archiveMore = r.linked >= 150; if (r.linked) console.log("Архів Instagram ↔ чати:", r); }).catch((e) => console.error("Архів Instagram ↔ чати:", e));
      await fixFirstContact(db).then((k) => { if (k) console.log("Повторні звернення замість перших:", k); }).catch((e) => console.error("Повторні звернення:", e));
    }
  }
  // Різні люди з однаковим імʼям, яких обʼєднали за хибною підказкою (запис 144), - один раз
  if (n > 2 && n % 2 === 0) {
    const seen = await splitNamesakes(db).catch((e) => { console.error("Тезки в одній картці:", e); return 0; });
    history += seen;
    if (!seen && splitting) await measureDuplicates(db).catch((e) => console.error("Підрахунок дублів:", e));
    splitting = seen > 0;
  }
  if (n % 5 === 3) history += await runOldMailings(db).catch((e) => { console.error("Минулі розсилки:", e); return 0; });
  if (n % 5 === 1) history += await runMissedMailings().catch((e) => { console.error("Розсилки без угод:", e); return 0; });
  // Дублі переписки (записи 80-81): розмови-дублі - раз на ~10 хв; повний прохід по повідомленнях - після запуску і раз на ~5 год
  if (n % 300 === 45 || n === 20) await dedupeConversations(db, { messages: n === 20 || n % 9000 === 45 })
    .then((r) => { if (r.conversations || r.messages) console.log("Дублі переписки:", r); }).catch((e) => console.error("Дублі переписки:", e));
  if (n === 21 || n % 300 === 47) await foldKommoDeals(db).then((k) => { if (k) console.log("Дублі угод з Kommo:", k); }).catch((e) => console.error("Дублі угод з Kommo:", e));
  if (n > 20 && n % 30 === 11) {
    const from = new Date();
    await dedupeRecent(db, dupSince).then((r) => { dupSince = r.next ?? new Date(from.getTime() - 60_000); if (r.marked) console.log("Нові копії повідомлень:", r.marked); })
      .catch((e) => console.error("Нові копії повідомлень:", e));
  }
  if (n === 22 || n % 9000 === 47) await measureDuplicates(db).catch((e) => console.error("Підрахунок дублів:", e));
  // Реклама за заготовленими текстами і напрямки угод (записи 83-84) - порціями, поки є що перевіряти
  if (n % 10 === 6) history += await runCtaBackfill(db).then((r) => r.checked).catch((e) => { console.error("Заготовлені тексти реклами:", e); return 0; });
  if (n % 10 === 9) history += await runDirectionBackfill(db).then((r) => r.checked).catch((e) => { console.error("Напрямки угод:", e); return 0; });
  // Хто чекає відповіді, кому нагадати, поля угоди з переписки; угоди без переписки 30 днів - у «Сплячі» (запис 133)
  if (n % 3 === 0) history += await runSignals(db).catch((e) => { console.error("Переписка угод:", e); return 0; });
  // Старі угоди туру, який щойно зʼявився в CRM окремим напрямком (запис 139), - один раз
  if (n === 7) await runTourBackfill(db).then((k) => { if (k) console.log("Угоди туру з власною назвою:", k); }).catch((e) => console.error("Угоди туру з власною назвою:", e));
  if (asleepMore || n % 600 === 350 || n === 90) asleepMore = (await runSleeping(db).catch((e) => { console.error("Сплячі угоди:", e); return 0; })) >= 200;
  // Instagram і Telegram однієї людини - підказка менеджеру (запис 134), приблизно раз на 5 хв
  if (n % 150 === 75) await runTelegramTwins(db).catch((e) => console.error("Telegram і Instagram однієї людини:", e));
  // Бронь без переписки: підказка, чий це чат (запис 151); перевірка раз на хвилину, пошук - коли змінився список
  if (n % 30 === 23) await runBookingMatches(db).catch((e) => console.error("Бронь і переписка однієї людини:", e));
  if (n % 30 === 17) await runKommoNameMatch().catch((e) => console.error("Kommo: збіг імен", e));
  // Самоналаштування каналів (раз на 10 хв) і каталог оголошень з рекламного кабінету (раз на 30 хв) - записи 44, 56-58
  if (n % 50 === 3) await runAutoSetup().catch((e) => console.error("Самоналаштування каналів:", e));
  if (n % 10 === 8) history += await runAdSpendSync(10).catch((e) => { console.error("Витрати реклами:", e); return 0; });
  // Маленькі копії превʼю історій, пересланих постів і постів під коментарями (запис 119) - історії зникають за добу
  if (n % 20 === 12) await runPreviewCache(10).catch((e) => console.error("Превʼю:", e));
  if (n % 50 === 7) await runAdSync().catch((e) => console.error("Каталог оголошень:", e));
  // Курс $ до EUR для ROAS (запис 128): перевіряємо приблизно щогодини, оновлюємо раз на добу
  // Таблиця бронювань з Google - раз на годину (запис 151); чи час, вирішує сама
  if (n % 30 === 19) await runBookingSheet().catch((e) => console.error("Таблиця бронювань:", (e as Error).message));
  if (n % 1200 === 25) await refreshSpendRate(db).catch((e) => console.error("Курс валюти реклами:", (e as Error).message));
  if (n % 1200 === 300) await dropExpiredSessions().catch((e) => console.error("Прострочені сесії:", e));
  // Переходи воронки «Продукт» за датами виїзду - приблизно щогодини
  if (n % 1200 === 10) await runProductAutomation(db).catch((e) => console.error("Автоматика «Продукт»:", e));
  if (n % 1200 === 610 || n === 30) await runPaymentReminders(db).catch((e) => console.error("Нагадування про оплати:", e));
  return events + sent + files + history;
}

async function main() {
  console.log("Обробник запущено");
  for (let n = 0; !stopping; n++) {
    try {
      const done = await tick(n);
      await sleep(done ? 200 : 2000);
    } catch (e) {
      console.error("Помилка обробника:", e);
      await sleep(5000);
    }
  }
  await sqlClient.end();
}

/** Кнопка «Оновити дані» (запис 151) - окремо від основної черги, щоб людина не чекала її кінця */
async function refreshLoop() {
  while (!stopping) {
    await runRefresh().catch((e) => console.error("Оновлення даних:", e));
    await sleep(1500);
  }
}

for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { stopping = true; });
main();
refreshLoop();
