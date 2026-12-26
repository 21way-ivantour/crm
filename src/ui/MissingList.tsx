"use client";
import { useState } from "react";
import { GAPS, gapsOf, type Gap } from "../lib/missing";
import { api, ApiError } from "./api";
import { Empty, Icon, toast } from "./components";
import type { Member } from "./MembersBox";
import { useTabs } from "./Shell";

const VISA_STATUSES = ["Потрібна віза", "Ми подали", "Подався сам", "Не потрібна"];

/** «Чого не вистачає» (запис 151): хто з туристів виїзду ще не готовий і чого саме бракує. Готові - одним числом */
export function MissingList({ people, tripEnd, loading, canEdit, onSaved }: { people: Member[]; tripEnd: string | null; loading: boolean; canEdit: boolean; onSaved: () => void }) {
  const tabs = useTabs();
  const [only, setOnly] = useState<Gap | null>(null);
  if (loading) return <div className="muted">Завантаження…</div>;
  if (!people.length) return <Empty>На цей виїзд ще немає туристів</Empty>;
  const all = people.map((m) => ({ m, g: gapsOf(m, tripEnd) }));
  const open = all.filter((x) => Object.keys(x.g).length).sort((a, b) => Object.keys(b.g).length - Object.keys(a.g).length || a.m.name.localeCompare(b.m.name, "uk"));
  const rows = open.filter((x) => !only || x.g[only]);
  const ready = all.length - open.length;
  async function visa(m: Member, v: string) {
    try { await api(`/api/bookings/${m.id}/member`, { method: "PUT", body: { booking: { visaSubmitted: v || null } } }); onSaved(); }
    catch (e) { toast((e as ApiError).message, true); }
  }
  return (
    <>
      <div className="chips" style={{ marginBottom: 12, alignItems: "center" }}>
        <button className={`chip ${only === null ? "active" : ""}`} aria-pressed={only === null} onClick={() => setOnly(null)}>Усі<span className="chip-n">{open.length}</span></button>
        {GAPS.map(([k, t]) => {
          const n = open.filter((x) => x.g[k]).length;
          return n > 0 && <button key={k} className={`chip ${only === k ? "active" : ""}`} aria-pressed={only === k} onClick={() => setOnly(only === k ? null : k)}>{t}<span className="chip-n">{n}</span></button>;
        })}
        {ready > 0 && <span className="small paid-ok">Готові: {ready} з {all.length}</span>}
      </div>
      {!rows.length ? <Empty>Усі готові до поїздки</Empty> : (
        <div className="card" style={{ padding: 0, overflow: "hidden" }}>
          <table className="table missing">
            <thead><tr><th>Турист</th>{GAPS.map(([k, t]) => <th key={k}>{t}</th>)}</tr></thead>
            <tbody>
              {rows.map(({ m, g }) => {
                const go = () => tabs.open(m.dealClientId && m.dealId ? m.dealClientId : m.clientId, m.dealClientId && m.dealId ? m.dealClientName ?? m.name : m.name, m.dealId ? { deal: m.dealId } : undefined);
                return (
                  <tr key={m.id} className="clickable" onClick={go}>
                    <td><button className="row-open" onClick={(e) => { e.stopPropagation(); go(); }}><b>{m.name}</b></button>{m.role && m.role !== "Сам" && <span className="small muted"> · {m.role}</span>}</td>
                    {GAPS.map(([k]) => (
                      <td key={k} className={g[k] ? "gap" : undefined} onClick={k === "visa" ? (e) => e.stopPropagation() : undefined}>
                        {k === "visa" && canEdit && !m.visaReceived && m.visaSubmitted !== "Не потрібна" ? (
                          <select className="cell-input" aria-label={`Віза: ${m.name}`} value={m.visaSubmitted ?? ""} onChange={(e) => visa(m, e.target.value)}>
                            <option value="">Не вказано</option>
                            {[...new Set([...VISA_STATUSES, m.visaSubmitted ?? ""].filter(Boolean))].map((x) => <option key={x}>{x}</option>)}
                          </select>
                        ) : g[k] ?? <Icon name="check" size={16} stroke={2.4} />}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
