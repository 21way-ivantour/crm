/** «Чого не вистачає» перед поїздкою (запис 151): паспорт, віза, квитки, договір, залишок. Спільне для екрана і сервера */
export const GAPS = [["passport", "Паспорт"], ["visa", "Віза"], ["tickets", "Квитки"], ["contract", "Договір"], ["balance", "Залишок"]] as const;
export type Gap = (typeof GAPS)[number][0];
export type GapInput = {
  status: string; hasPassport: boolean; passportValidUntil: string | null; visaSubmitted: string | null; visaReceived: boolean;
  contractUrl: string | null; route: string | null; docs: string[]; balanceEur: string; dueDate: string | null;
};

const dmy = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;
/** Стільки паспорт має діяти після повернення */
const PASSPORT_SPARE = 182 * 86400_000;

/** Що ще треба від цієї людини: пункт → коротко чому. Порожньо - людина готова. Скасовані броні не рахуються */
export function gapsOf(m: GapInput, tripEnd: string | null): Partial<Record<Gap, string>> {
  const g: Partial<Record<Gap, string>> = {};
  if (m.status === "Відміна") return g;
  const child = m.status === "Дитина";
  if (!m.hasPassport && !m.docs.includes("Паспорт")) g.passport = "немає";
  else if (m.passportValidUntil && tripEnd && Date.parse(m.passportValidUntil) < Date.parse(tripEnd) + PASSPORT_SPARE) g.passport = `діє до ${dmy(m.passportValidUntil)}`;
  if (m.visaSubmitted !== "Не потрібна" && !m.visaReceived && !m.docs.includes("Віза")) {
    g.visa = m.visaSubmitted === "Ми подали" || m.visaSubmitted === "Подався сам" ? "подано, чекаємо" : m.visaSubmitted ? "ще не подано" : "не вказано";
  }
  if (!m.docs.includes("Квитки") && !m.route?.trim()) g.tickets = "немає";
  // За дитину договір і оплата - у дорослого
  if (!child && !m.contractUrl && !m.docs.includes("Договір")) g.contract = "немає";
  const left = Math.round(Number(m.balanceEur) * 100) / 100;
  if (left > 0) g.balance = `${new Intl.NumberFormat("uk-UA").format(left)} €${m.dueDate ? ` до ${dmy(m.dueDate).slice(0, 5)}` : ""}`;
  return g;
}
