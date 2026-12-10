"use client";
import { useState, type FormEvent } from "react";

const box = { maxWidth: 360, margin: "12vh auto", background: "#fff", padding: 32, borderRadius: 12, boxShadow: "0 2px 12px rgba(0,0,0,.08)" } as const;
const input = { width: "100%", padding: "10px 12px", margin: "6px 0 14px", border: "1px solid #d0d5dd", borderRadius: 8, fontSize: 15, boxSizing: "border-box" } as const;

export default function PasswordPage() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [repeat, setRepeat] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (next !== repeat) return setError("Паролі не збігаються");
    const r = await fetch("/api/auth/password", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ current, next }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return setError(j.message ?? "Не вдалося змінити пароль");
    location.href = "/";
  }

  return (
    <form onSubmit={submit} style={box}>
      <h1 style={{ fontSize: 22, marginTop: 0 }}>Зміна пароля</h1>
      <p style={{ color: "#667085", fontSize: 14 }}>Щонайменше 10 символів, літери та цифри.</p>
      <label>Поточний (тимчасовий) пароль<input style={input} type="password" value={current} onChange={(e) => setCurrent(e.target.value)} required /></label>
      <label>Новий пароль<input style={input} type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" required /></label>
      <label>Повторіть новий пароль<input style={input} type="password" value={repeat} onChange={(e) => setRepeat(e.target.value)} autoComplete="new-password" required /></label>
      {error && <p style={{ color: "#b42318" }}>{error}</p>}
      <button style={{ width: "100%", padding: 12, background: "#1d4ed8", color: "#fff", border: 0, borderRadius: 8, fontSize: 15 }}>Зберегти</button>
    </form>
  );
}
