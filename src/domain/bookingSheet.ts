/**
 * Таблиця бронювань і оплат з Google (запис 151): CRM сама забирає її раз на годину і за кнопкою «Оновити дані».
 * Менеджери ведуть таблицю, CRM її лише читає - за посиланням «Усі, хто має посилання». Посилання зберігається на «Інтеграціях».
 */
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "../db/client";
import { remote } from "../connectors/remote";
import { AppError } from "../lib/errors";
import { alone } from "../lib/lock";
import { getSecret, setSecret } from "../lib/settings";
import { audit, SYSTEM, type Actor } from "./audit";
import { autoLinkClients } from "./autolink";
import { closeFinishedTasks, runPaymentReminders } from "./automation";
import { importBookingSheet, readWorkbook, type SheetRows } from "./bookings";
import { loadState, saveState } from "./syncState";

const KEY = "booking_sheet";
const EVERY_MS = 60 * 60_000;
type State = { hash?: string; checkedAt?: number; importedAt?: number; bookings?: number; error?: string | null };

export const sheetId = (link: string) => link.match(/docs\.google\.com\/spreadsheets\/d\/([A-Za-z0-9_-]{20,})/)?.[1] ?? null;

export async function saveSheetLink(actor: Actor, link: string | null) {
  if (link && !sheetId(link)) throw new AppError("bad_link", "Потрібне посилання на Google Таблицю: docs.google.com/spreadsheets/…");
  await setSecret("BOOKING_SHEET_URL", link ? `https://docs.google.com/spreadsheets/d/${sheetId(link)}` : null, actor.userId);
  await saveState(db, KEY, {});
  await audit(db, actor, "booking_sheet.link", "integration");
}

export async function sheetStatus() {
  const st = await loadState<State>(db, KEY);
  const link = await getSecret("BOOKING_SHEET_URL");
  return { link: link ?? null, checkedAt: st.checkedAt ? new Date(st.checkedAt).toISOString() : null, importedAt: st.importedAt ? new Date(st.importedAt).toISOString() : null, error: st.error ?? null };
}

/** Порожня чи недорахована таблиця не має права прибрати виїзди й броні з CRM */
async function assertWhole(sheets: SheetRows) {
  const rows = (sheets["Бронювання"] ?? []).filter((r) => Object.values(r).some((v) => v !== null && v !== "")).length;
  const [cur] = await db.execute(sql`select count(*)::int as n from bookings where external_key is not null`) as unknown as { n: number }[];
  if (!rows) throw new Error("У таблиці немає листа «Бронювання» або він порожній");
  if (cur!.n >= 10 && rows < cur!.n / 2) throw new Error(`Таблиця прийшла неповною: ${rows} рядків замість ${cur!.n}. Дані в CRM не змінено`);
  if (cur!.n >= 10 && !(sheets["Довідники"] ?? []).length && !(sheets["Тури"] ?? []).length) throw new Error("У таблиці немає листів «Тури» і «Довідники». Дані в CRM не змінено");
}

export type SheetResult = { skipped?: "no_link" | "not_due" | "same"; bookings?: number; changed?: boolean };

/** force - не чекати години; незмінену таблицю повторно не імпортуємо */
export const runBookingSheet = (force = false): Promise<SheetResult> => alone("booking_sheet", async () => {
  const link = await getSecret("BOOKING_SHEET_URL");
  const id = link ? sheetId(link) : null;
  if (!id) return { skipped: "no_link" };
  const st = await loadState<State>(db, KEY);
  if (!force && st.checkedAt && Date.now() - st.checkedAt < EVERY_MS) return { skipped: "not_due" };
  try {
    const sheets = await readWorkbook(await remote.googleSheet(id));
    // День у відбитку: статуси «Прострочено» і «Завершено» залежать від дати, тож раз на добу проходимо і незмінену таблицю
    const hash = createHash("sha256").update(new Date().toISOString().slice(0, 10)).update(JSON.stringify(sheets)).digest("hex");
    if (hash === st.hash) {
      await saveState(db, KEY, { ...st, checkedAt: Date.now(), error: null });
      return { skipped: "same", bookings: st.bookings };
    }
    await assertWhole(sheets);
    const res = await db.transaction((tx) => importBookingSheet(tx, SYSTEM, sheets), { isolationLevel: "read committed" });
    await autoLinkClients(db).catch((e) => console.error("Автозвʼязка після таблиці:", (e as Error).message));
    await closeFinishedTasks(db).then(() => runPaymentReminders(db)).catch((e) => console.error("Задачі про оплату після таблиці:", (e as Error).message));
    await saveState(db, KEY, { hash, checkedAt: Date.now(), importedAt: Date.now(), bookings: res.bookings, error: null });
    return { bookings: res.bookings, changed: true };
  } catch (e) {
    await saveState(db, KEY, { ...st, checkedAt: Date.now(), error: (e as Error).message.slice(0, 300) });
    throw e;
  }
});
