"use client";
/**
 * Поля, що редагуються прямо в картці, без окремих вікон (записи 30, 32).
 * Зберігається при виході з поля (або Enter). Сервер перевіряє, що значення не змінив інший менеджер (expected),
 * інакше показує, хто що змінив, і поле повертається до актуального значення (запис 31).
 */
import { useEffect, useState } from "react";
import { ApiError } from "./api";
import { toast } from "./components";

type SaveFn = (value: string | null, previous: string | null) => Promise<unknown>;

async function run(save: SaveFn, v: string | null, prev: string | null, setBusy: (b: boolean) => void, onDone?: () => void) {
  setBusy(true);
  try { await save(v, prev); onDone?.(); }
  catch (e) {
    const err = e as ApiError;
    toast(err.status === 409 ? "Це поле щойно змінив інший менеджер - показуємо актуальне значення" : err.message, true);
    onDone?.();
  } finally { setBusy(false); }
}

export function InlineText({ label, value, save, disabled, type = "text", placeholder, multiline, onDone, normalize }: {
  label: string; value: string | null | undefined; save: SaveFn; disabled?: boolean; type?: "text" | "date" | "number";
  placeholder?: string; multiline?: boolean; onDone?: () => void; normalize?: (v: string) => string;
}) {
  const [v, setV] = useState(value ?? "");
  const [busy, setBusy] = useState(false);
  const [focused, setFocused] = useState(false);
  // Поки менеджер не редагує поле - показуємо свіже значення з сервера (зміни інших менеджерів)
  useEffect(() => { if (!focused) setV(value ?? ""); }, [value, focused]);
  const commit = () => {
    setFocused(false);
    const next = normalize ? normalize(v.trim()) : v.trim();
    if (next === (value ?? "")) return;
    run(save, next || null, value ?? null, setBusy, onDone);
  };
  const common = {
    className: `inline-input ${busy ? "saving" : ""}`, value: v, disabled: disabled || busy, placeholder: placeholder ?? "—", "aria-label": label,
    onFocus: () => setFocused(true), onBlur: commit,
  };
  return (
    <label className="inline-field">
      <span>{label}</span>
      {multiline
        ? <textarea {...common} rows={2} onChange={(e) => setV(e.target.value)} />
        : <input {...common} type={type} onChange={(e) => setV(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") { setV(value ?? ""); (e.target as HTMLInputElement).blur(); } }} />}
    </label>
  );
}

export function InlineSelect({ label, value, options, save, disabled, empty = "—", onDone }: {
  label: string; value: string | null | undefined; options: { value: string; label: string }[]; save: SaveFn; disabled?: boolean; empty?: string | null; onDone?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <label className="inline-field">
      <span>{label}</span>
      <select className={`inline-input ${busy ? "saving" : ""}`} aria-label={label} disabled={disabled || busy} value={value ?? ""}
        onChange={(e) => run(save, e.target.value || null, value ?? null, setBusy, onDone)}>
        {empty !== null && <option value="">{empty}</option>}
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </label>
  );
}
