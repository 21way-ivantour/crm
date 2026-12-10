/**
 * Фоновий обробник (окремий процес/контейнер): вхідні події, черга відправки, файли, автоматичні задачі.
 * Запуск: npm run worker
 */
import { db, sqlClient } from "../db/client";
import { processPending } from "../domain/events";
import { sendQueued } from "../domain/outbound";
import { generateAutoTasks } from "../domain/tasks";
import { downloadPendingAttachments } from "./attachments";

let stopping = false;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function tick(n: number) {
  const events = await processPending(100);
  const sent = await sendQueued(20);
  const files = await downloadPendingAttachments(10);
  if (n % 30 === 0) await generateAutoTasks(db);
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
