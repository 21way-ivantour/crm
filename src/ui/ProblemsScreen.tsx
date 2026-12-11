"use client";
import Link from "next/link";
import { api, ApiError } from "./api";
import { Empty, toast } from "./components";
import { PRIORITY } from "./labels";
import { canDo, useMe, useTabs } from "./Shell";
import { useData } from "./useData";

type Target = { clientId: string; dealId: string | null; name: string };
type Problem = { code: string; severity: "high" | "medium" | "low"; title: string; count: number; sample?: Record<string, unknown>[]; targets?: Target[] };
const LINK: Record<string, { href: string; text: string }> = {
  unanswered: { href: "/deals", text: "До угод" },
  duplicates: { href: "/clients", text: "До клієнтів" },
  deals_unassigned: { href: "/deals", text: "До угод" },
};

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
        <div className="card" key={p.code}>
          <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
            <span className={`pill sev-${p.severity}`}>{PRIORITY[p.severity]}</span>
            <h3 style={{ flex: 1 }}>{p.title}</h3>
            <span className="stat" style={{ fontSize: 22 }}>{p.count}</span>
            {p.targets && p.targets.length > 0
              ? <button className="btn btn-sm btn-primary" onClick={() => tabs.openMany(p.targets!.map((t) => ({ id: t.clientId, name: t.name, deal: t.dealId })))}>
                  Відкрити {p.targets.length === 1 ? "угоду" : `усі ${p.targets.length} у вкладках`}</button>
              : LINK[p.code] && <Link className="btn btn-sm" href={LINK[p.code]!.href}>{LINK[p.code]!.text}</Link>}
          </div>
          {p.targets && p.targets.length > 0 && (
            <div className="chips" style={{ marginTop: 10 }}>
              {p.targets.map((t) => <button key={t.clientId} className="chip" onClick={() => tabs.open(t.clientId, t.name, t.dealId ? { deal: t.dealId } : undefined)}>{t.name}</button>)}
            </div>
          )}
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
        </div>
      ))}
    </div>
  );
}
