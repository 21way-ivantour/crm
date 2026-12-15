/** Зони заповнення виїздів (запис 102) - спільні для екрана і тестів */
/** «Жовта зона заповнення від N місць» - параметр з аркуша «Довідники» таблиці бронювань */
export const YELLOW_FROM = 7;
export type Zone = "red" | "yellow" | "green" | "grey";
export const ZONE_LABEL: Record<Zone, string> = { red: "мало місць продано", yellow: "добре заповнений", green: "повний", grey: "у турі або минув" };

/**
 * Зона заповнення виїзду (запис 102), як колонка «Зона» в таблиці бронювань:
 * сіра - тур іде або минув (чи закритий), зелена - продано всі місця, жовта - від 7 місць, червона - менше.
 */
export function zoneOf(d: { startDate: string | null; seatLimit: number | null; status: string | null }, booked: number, today = new Date().toISOString().slice(0, 10)): Zone {
  if ((d.startDate && d.startDate <= today) || /відбув|закрит|скасов/i.test(d.status ?? "")) return "grey";
  const limit = d.seatLimit ?? 0;
  if (limit > 0 && booked >= limit) return "green";
  if (booked >= Math.min(YELLOW_FROM, Math.max(1, limit - 1))) return "yellow";
  return "red";
}

