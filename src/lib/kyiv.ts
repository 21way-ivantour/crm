/** Дні за київським часом: менеджери думають днями, а база зберігає мітки часу */
export const TZ = "Europe/Kyiv";
const DAY_FMT = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
const FULL_FMT = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });

/** Дата в Києві: 2026-12-24 */
export const kyivDay = (d: Date) => DAY_FMT.format(d);

/** Мітка часу для години hour у день day за Києвом (з літнім часом) */
export function kyivTime(day: string, hour = 0): Date {
  const guess = new Date(`${day}T${String(hour).padStart(2, "0")}:00:00Z`);
  const p = Object.fromEntries(FULL_FMT.formatToParts(guess).map((x) => [x.type, x.value]));
  const seen = Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}Z`);
  return new Date(guess.getTime() - (seen - guess.getTime()));
}

export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T12:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
}
