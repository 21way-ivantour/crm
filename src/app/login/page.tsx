"use client";
import { useState, type FormEvent } from "react";

export default function LoginPage() {
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const r = await fetch("/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ login, password }) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) return setError(j.message ?? "Не вдалося увійти");
    location.href = j.mustChangePassword ? "/password" : "/";
  }

  return (
    <div className="auth">
      <form onSubmit={submit} className="auth-card">
        <div style={{ padding: "0 0 24px", textAlign: "center" }}><img src="/logo.svg" alt="21° WAY" className="login-logo" style={{ objectFit: "contain" }} /><div style={{ fontWeight: 700, fontSize: 17 }}>21° WAY CRM</div></div>
        <h1>Вхід</h1>
        <p className="muted" style={{ margin: "0 0 24px" }}>Логін і пароль видає адміністратор.</p>
        <div className="field"><label className="label">Логін</label><input className="input" value={login} onChange={(e) => setLogin(e.target.value)} autoComplete="username" autoFocus required /></div>
        <div className="field"><label className="label">Пароль</label><input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required /></div>
        {error && <p className="error-text">{error}</p>}
        <button disabled={busy} className="btn btn-primary" style={{ width: "100%", height: 48 }}>{busy ? "Входимо…" : "Увійти"}</button>
      </form>
    </div>
  );
}
