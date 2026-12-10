"use client";
import { useState, type FormEvent } from "react";

const box = { maxWidth: 360, margin: "12vh auto", background: "#fff", padding: 32, borderRadius: 12, boxShadow: "0 2px 12px rgba(0,0,0,.08)" } as const;
const input = { width: "100%", padding: "10px 12px", margin: "6px 0 14px", border: "1px solid #d0d5dd", borderRadius: 8, fontSize: 15, boxSizing: "border-box" } as const;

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
    <form onSubmit={submit} style={box}>
      <h1 style={{ fontSize: 22, marginTop: 0 }}>Вхід до CRM</h1>
      <label>Логін<input style={input} value={login} onChange={(e) => setLogin(e.target.value)} autoComplete="username" required /></label>
      <label>Пароль<input style={input} type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required /></label>
      {error && <p style={{ color: "#b42318" }}>{error}</p>}
      <button disabled={busy} style={{ width: "100%", padding: 12, background: "#1d4ed8", color: "#fff", border: 0, borderRadius: 8, fontSize: 15 }}>
        {busy ? "Входимо…" : "Увійти"}
      </button>
      <p style={{ color: "#667085", fontSize: 13 }}>Логін і пароль видає адміністратор.</p>
    </form>
  );
}
