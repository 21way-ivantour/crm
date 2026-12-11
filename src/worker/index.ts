/**
 * Фоновий обробник (окремий процес/контейнер): вхідні події, черга відправки, файли, автоматичні задачі.
 * Запуск: npm run worker
 */
import { db, sqlClient } from "../db/client";
import { processPending } from "../domain/events";
import { sendQueued } from "../domain/outbound";
import { generateAutoTasks } from "../domain/tasks";
import { downloadPendingAttachments } from "./attachments";
import { runProductAutomation } from "../domain/automation";
import { enrichZernioProfiles } from "../domain/enrich";

let stopping = false;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function tick(n: number) {
  const events = await processPending(100);
  const sent = await sendQueued(20);
  const files = await downloadPendingAttachments(10);
  if (n % 30 === 0) await generateAutoTasks(db);
  // Профілі Instagram/Facebook/WhatsApp (імʼя, @нік, аватарка) - приблизно раз на хвилину невеликими порціями
  if (n % 20 === 5) await enrichZernioProfiles(10).catch((e) => console.error("Профілі Zernio:", e));
  // Переходи воронки «Продукт» за датами виїзду - приблизно щогодини
  if (n % 1200 === 10) await runProductAutomation(db).catch((e) => console.error("Автоматика «Продукт»:", e));
  return events + sent + files;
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

for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { stopping = true; });
main();
