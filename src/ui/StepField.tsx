"use client";
import { useEffect, useState } from "react";
import { addDays, kyivDay } from "../lib/kyiv";
import { api, ApiError } from "./api";
import { toast } from "./components";
import type { Deal } from "./types";

const day = (v: string | null | undefined) => (v ? kyivDay(new Date(v)) : "");
/** «сьогодні», «завтра», «28 груд.» */
export function stepDay(v: string): string {
  const d = day(v), today = kyivDay(new Date());
  if (d === today) return "сьогодні";
  if (d === addDays(today, 1)) return "завтра";
  return new Date(`${d}T12:00:00Z`).toLocaleDateString("uk-UA", { day: "numeric", month: "short", timeZone: "UTC" });
}
export const stepLate = (v: string | null | undefined) => !!v && day(v) < kyivDay(new Date());

/** «Наступний крок» угоди (запис 133): що зробити й коли. Дату без тексту ставить CRM - коли варто нагадати про себе */
export function StepField({ deal, canEdit, onSaved }: { deal: Deal; canEdit: boolean; onSaved: () => void }) {
  const [text, setText] = useState(deal.nextStepText ?? "");
  useEffect(() => setText(deal.nextStepText ?? ""), [deal.id, deal.nextStepText]);
  const [busy, setBusy] = useState(false);
  const date = day(deal.nextStepAt);
  async function save(body: { day?: string | null; text?: string; done?: boolean }) {
    setBusy(true);
    try { await api(`/api/deals/${deal.id}/step`, { body }); }
    catch (e) { toast((e as ApiError).message, true); }
    setBusy(false);
    onSaved();
  }
  const today = kyivDay(new Date());
  const put = (n: number) => save({ day: addDays(today, n), text });
  return (
    <div className="field step-field">
      <label className="label" htmlFor={`step-${deal.id}`}>Наступний крок{deal.nextStepAt && deal.nextStepAuto ? " · нагадати про себе" : ""}</label>
      <div className="step-line">
        <input id={`step-${deal.id}`} className="input" placeholder="Що зробити" maxLength={300} disabled={!canEdit || busy} value={text} onChange={(e) => setText(e.target.value)}
          onBlur={() => { if (text.trim() !== (deal.nextStepText ?? "")) save({ day: date || addDays(today, 1), text }); }}
          onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />
        <input className={`input ${stepLate(deal.nextStepAt) ? "late" : ""}`} type="date" aria-label="Дата наступного кроку" disabled={!canEdit || busy} value={date} min={today}
          onChange={(e) => { if (e.target.value !== date && (!e.target.value || e.target.value >= "2026")) save({ day: e.target.value || null, text }); }} />
      </div>
      {canEdit && (
        <div className="chips step-chips">
          {([["Завтра", 1], ["Через 3 дні", 3], ["Через тиждень", 7]] as const).map(([label, n]) => (
            <button key={n} className="chip" disabled={busy} onMouseDown={(e) => e.preventDefault()} onClick={() => put(n)}>{label}</button>
          ))}
          {deal.nextStepAt && <button className="chip" disabled={busy} onMouseDown={(e) => e.preventDefault()} onClick={() => save({ done: true })}>Зроблено</button>}
        </div>
      )}
    </div>
  );
}
