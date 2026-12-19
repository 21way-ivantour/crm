"use client";
import { useState, type FormEvent } from "react";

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
    <div className="auth">
      <form onSubmit={submit} className="auth-card">
        <h1>Зміна пароля</h1>
        <p className="muted" style={{ margin: "0 0 24px" }}>Щонайменше 12 символів: малі й великі літери та цифри.</p>
        <div className="field"><label className="label">Поточний (тимчасовий) пароль</label><input className="input" type="password" value={current} onChange={(e) => setCurrent(e.target.value)} required /></div>
        <div className="field"><label className="label">Новий пароль</label><input className="input" type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" required /></div>
        <div className="field"><label className="label">Повторіть новий пароль</label><input className="input" type="password" value={repeat} onChange={(e) => setRepeat(e.target.value)} autoComplete="new-password" required /></div>
        {error && <p className="error-text">{error}</p>}
        <button className="btn btn-primary" style={{ width: "100%", height: 48 }}>Зберегти</button>
      </form>
    </div>
  );
}
