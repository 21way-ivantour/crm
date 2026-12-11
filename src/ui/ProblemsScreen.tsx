"use client";
import Link from "next/link";
import { useState } from "react";
import { dateTime } from "./format";
import { api, ApiError } from "./api";
import { Empty, toast } from "./components";
import { PRIORITY } from "./labels";
import { canDo, useMe, useTabs } from "./Shell";
import { useData } from "./useData";

type Target = { clientId: string; dealId: string | null; name: string; dealTitle?: string | null; stage?: string | null; responsible?: string | null; lastAt?: string | null };
type Problem = { code: string; severity: "high" | "medium" | "low"; title: string; count: number; sample?: Record<string, unknown>[]; targets?: Target[] };

/** Що зламалося або чекає людини: з кнопкою «Повторити» для подій і відправок */
export function ProblemsScreen() {
  const me = useMe();
  const tabs = useTabs();
  const { data, reload } = useData<Problem[]>("/api/problems", 30000);
  const canFix = canDo(me, "settings", "edit");

  async function retry(kind: "events" | "outbound", id: unknown) {
    try { await api(`/api/${kind}/${String(id)}/retry`, { method: "POST" }); toast("Повторено"); reload(); }
    catch (e) { toast((e as ApiError).message, true); }
  }

  return (
    <div className="page">
      <div className="page-head"><h1>Проблеми</h1></div>
      {!data ? <div className="muted">Завантаження…</div> : data.length === 0 ? <Empty>Усе працює, проблем немає</Empty> : data.map((p) => (
        <ProblemBlock key={p.code} p={p} onOpen={(t) => tabs.open(t.clientId, t.name, t.dealId ? { deal: t.dealId } : undefined)}>
          {p.code === "events_failed" && p.sample?.map((s) => (
            <div key={String(s.id)} className="small" style={{ display: "flex", gap: 10, padding: "8px 0", borderTop: "1px solid var(--hairline-soft)", marginTop: 8 }}>
              <span className="muted">{String(s.provider)}</span><span className="ellipsis" style={{ flex: 1 }}>{String(s.error ?? "")}</span>
              {canFix && <button className="btn btn-sm" onClick={() => retry("events", s.id)}>Повторити</button>}
            </div>
          ))}
          {p.code === "outbound_failed" && p.sample?.map((s) => (
            <div key={String(s.id)} className="small" style={{ display: "flex", gap: 10, padding: "8px 0", borderTop: "1px solid var(--hairline-soft)", marginTop: 8 }}>
              <span className="ellipsis" style={{ flex: 1 }}>{String(s.error ?? "")}</span>
              {s.clientId ? <Link className="btn btn-sm btn-ghost" href={`/clients/${String(s.clientId)}`}>Відкрити угоду</Link> : null}
              {canDo(me, "chats", "create") && <button className="btn btn-sm" onClick={() => retry("outbound", s.id)}>Відправити ще раз</button>}
            </div>
          ))}
          {p.code === "channel_silent" && p.sample?.map((s) => (
            <div key={String(s.id)} className="small" style={{ padding: "6px 0" }}>{String(s.name)} · {s.lastEventAt ? `остання подія ${new Date(String(s.lastEventAt)).toLocaleString("uk-UA")}` : "подій ще не було"}</div>
          ))}
        </ProblemBlock>
      ))}
    </div>
  );
}

/**
 * Проблема - пункт, що розгортається (запис 63): усередині пронумерована таблиця людей,
 * клік по рядку одразу відкриває вкладку з угодою цієї людини.
 */
function ProblemBlock({ p, onOpen, children }: { p: Problem; onOpen: (t: Target) => void; children?: React.ReactNode }) {
  const [open, setOpen] = useState(p.severity === "high");
  const t = p.targets ?? [];
  return (
    <div className={`card problem ${open ? "open" : ""}`}>
      <button className="problem-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className={`pill sev-${p.severity}`}>{PRIORITY[p.severity]}</span>
        <h3>{p.title}</h3>
        <span className="problem-count">{p.count}</span>
        <span className="problem-caret" aria-hidden>{open ? "▴" : "▾"}</span>
      </button>
      {open && t.length > 0 && (
        <table className="table problem-table">
          <thead><tr><th style={{ width: 44 }}>№</th><th>Клієнт</th><th className="hide-sm">Угода</th><th className="hide-sm">Етап</th><th className="hide-sm">Відповідальний</th><th>Остання активність</th></tr></thead>
          <tbody>
            {t.map((x, i) => (
              <tr key={x.clientId} className="clickable" onClick={() => onOpen(x)} title="Відкрити угоду">
                <td className="muted">{i + 1}</td>
                <td><b>{x.name}</b></td>
                <td className="hide-sm ellipsis" style={{ maxWidth: 260 }}>{x.dealTitle ?? <span className="muted">—</span>}</td>
                <td className="hide-sm">{x.stage ?? <span className="muted">—</span>}</td>
                <td className="hide-sm">{x.responsible ?? <span className="muted">не призначено</span>}</td>
                <td className="muted">{x.lastAt ? dateTime(x.lastAt) : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {open && t.length < p.count && t.length > 0 && <div className="small muted" style={{ marginTop: 8 }}>Показано {t.length} з {p.count}</div>}
      {open && children}
    </div>
  );
}
