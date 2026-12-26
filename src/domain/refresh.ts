/**
 * «Оновити дані» (запис 151): одразу питає всі підключення - рекламний кабінет, чати Zernio і Telegram, Kommo, таблицю бронювань.
 * Запит кладе веб-процес, виконує обробник (worker) окремим циклом; хід видно в sync_state «refresh».
 * Tilda, ManyChat і ChatPlace надсилають події самі - запитувати там нічого.
 */
import { sql } from "drizzle-orm";
import { db } from "../db/client";
import { getSecret } from "../lib/settings";
import { refreshAds } from "./ads";
import { runBookingSheet } from "./bookingSheet";
import { pendingChats, recentChats } from "./history";
import { runKommoPeople } from "./kommoPeople";
import { refreshSpendRate } from "./marketing";
import { loadState, saveState } from "./syncState";

export type SourceKey = "ads" | "zernio" | "unipile" | "kommo" | "sheet";
type Step = { state: "wait" | "run" | "ok" | "error"; text?: string; at?: number };
type State = { requestedAt?: number; by?: string; startedAt?: number; finishedAt?: number; steps?: Partial<Record<SourceKey, Step>> };
const KEY = "refresh";
const LABEL: Record<SourceKey, string> = {
  ads: "Рекламний кабінет", zernio: "Instagram, Facebook, WhatsApp", unipile: "Telegram", kommo: "Kommo", sheet: "Таблиця бронювань",
};
/** Обробник перезапустився посеред оновлення - за цей час вважаємо його перерваним */
const DEAD_MS = 5 * 60_000;
/** Щойно оновили - друге натискання не йде в кабінет удруге */
const COOL_MS = 20_000;

const running = (s: State, now = Date.now()) => !!s.requestedAt && s.requestedAt > (s.finishedAt ?? 0) && now - s.requestedAt < DEAD_MS;

async function sources(): Promise<SourceKey[]> {
  const acc = await db.execute(sql`select distinct provider::text as p from channel_accounts where is_active`) as unknown as { p: string }[];
  const has = (p: string) => acc.some((a) => a.p === p);
  const zernio = !!(await getSecret("ZERNIO_API_KEY"));
  return [
    ...(zernio ? ["ads" as const] : []), ...(zernio && has("zernio") ? ["zernio" as const] : []),
    ...((await getSecret("UNIPILE_API_KEY")) && has("unipile") ? ["unipile" as const] : []),
    ...((await getSecret("KOMMO_TOKEN")) ? ["kommo" as const] : []), ...((await getSecret("BOOKING_SHEET_URL")) ? ["sheet" as const] : []),
  ];
}

export async function requestRefresh(by: string) {
  const s = await loadState<State>(db, KEY);
  const now = Date.now();
  if (!running(s, now) && now - (s.finishedAt ?? 0) > COOL_MS) {
    const keys = await sources();
    await saveState(db, KEY, { requestedAt: now, by, steps: Object.fromEntries(keys.map((k) => [k, { state: "wait" }])) } satisfies State);
  }
  return refreshStatus();
}

/** Стан кнопки: чи йде оновлення і наскільки свіжі дані кожного підключення (враховує і планові проходи) */
export async function refreshStatus() {
  const s = await loadState<State>(db, KEY);
  const [ads, chats, kommo, sheet] = await Promise.all([
    loadState<{ at?: number }>(db, "ads_live"), loadState<{ zernio?: number; unipile?: number }>(db, "recent_chats"),
    loadState<{ liveAt?: number }>(db, "kommo_people"), loadState<{ checkedAt?: number; error?: string | null }>(db, "booking_sheet"),
  ]);
  const at: Record<SourceKey, number | undefined> = { ads: ads.at, zernio: chats.zernio, unipile: chats.unipile, kommo: kommo.liveAt, sheet: sheet.error ? undefined : sheet.checkedAt };
  const on = running(s);
  const rows = (await sources()).map((k) => {
    const st = s.steps?.[k];
    const t = Math.max(at[k] ?? 0, st?.state === "ok" ? st.at ?? 0 : 0);
    // Помилка ручного оновлення зникає, щойно плановий прохід удався
    const failed = st?.state === "error" && (st.at ?? 0) >= t;
    return { key: k, label: LABEL[k], at: t ? new Date(t).toISOString() : null, state: on ? st?.state ?? "wait" : failed ? "error" : "ok", text: failed || on || st?.state === "ok" ? st?.text ?? null : null };
  });
  return { running: on, finishedAt: s.finishedAt ? new Date(s.finishedAt).toISOString() : null, by: s.by ?? null, sources: rows };
}

const plural = (n: number, one: string, few: string, many: string) => `${n} ${n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? few : many}`;

/** Нові повідомлення догружає основна черга обробника; чекаємо, поки вона спорожніє */
async function chats(p: "zernio" | "unipile", waitMs: number) {
  const r = await recentChats([p]);
  if (r.errors.length && r.errors.length >= r.accounts) throw new Error(r.errors[0]);
  const until = Date.now() + waitMs;
  while (r.found && Date.now() < until && await pendingChats([p]) > 0) await new Promise((x) => setTimeout(x, 1000));
  return r.errors.length ? r.errors.join("; ") : r.found ? plural(r.found, "чат з новим", "чати з новим", "чатів з новим") : "нового немає";
}

const RUN: Record<SourceKey, (waitMs: number) => Promise<string>> = {
  ads: async () => {
    await refreshSpendRate(db).catch(() => null);
    const r = await refreshAds();
    return `${plural(r.updated, "оголошення", "оголошення", "оголошень")}${r.live ? "" : ", без живих даних"}${r.error ? ` · ${r.error}` : ""}`;
  },
  zernio: (w) => chats("zernio", w),
  unipile: (w) => chats("unipile", w),
  kommo: async () => { await runKommoPeople(Date.now(), true); return "оновлено"; },
  sheet: async () => { const r = await runBookingSheet(true); return r.changed ? plural(r.bookings ?? 0, "бронь", "броні", "броней") : "без змін"; },
};

/** Для обробника: виконати запит, якщо він є */
export async function runRefresh(waitMs = 60_000): Promise<boolean> {
  const s = await loadState<State>(db, KEY);
  if (!running(s) || (s.startedAt ?? 0) >= s.requestedAt!) return false;
  s.startedAt = Date.now();
  const steps = (s.steps ??= {});
  const keys = Object.keys(steps) as SourceKey[];
  for (const k of keys) steps[k] = { state: "run" };
  let saving = saveState(db, KEY, s);
  const mark = (k: SourceKey, v: Step) => { steps[k] = v; const copy = structuredClone(s); saving = saving.then(() => saveState(db, KEY, copy)); return saving; };
  await Promise.all(keys.map(async (k) => {
    try { await mark(k, { state: "ok", text: await RUN[k](waitMs), at: Date.now() }); }
    catch (e) { console.error("Оновлення даних,", LABEL[k], (e as Error).message); await mark(k, { state: "error", text: (e as Error).message.slice(0, 200), at: Date.now() }); }
  }));
  s.finishedAt = Date.now();
  await saving;
  await saveState(db, KEY, s);
  return true;
}
