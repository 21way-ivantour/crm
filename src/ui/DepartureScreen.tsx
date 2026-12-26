"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useActive } from "./active";
import { DepartureDealsModal } from "./DashboardScreen";
import { Empty } from "./components";
import { eur } from "./format";
import { day, passportSoon, type Member } from "./MembersBox";
import { canDo, useMe, useTabs } from "./Shell";
import { api, ApiError } from "./api";
import { toast } from "./components";
import { useData } from "./useData";
import { useStored } from "./useData";
import { InviteList } from "./InviteList";
import { MissingList } from "./MissingList";
import { gapsOf } from "../lib/missing";

type Dep = {
  departure: { id: string; title: string; startDate: string | null; endDate: string | null; seatLimit: number | null; priceEur: string | null };
  direction: string | null; openDeals: number; booked: number; fromBookings: boolean; paidEur: string; expectedEur: string;
};

type Col = { key: string; label: string; get: (m: Member) => string | number | null; money?: boolean; date?: boolean; wide?: boolean;
  /** Редагується прямо в таблиці (запис 87): поле броні і вид поля */
  edit?: { field: "visaSubmitted" | "visaSubmittedAt" | "visaReceived" | "visaReceivedAt"; kind: "visa" | "date" | "check" }; link?: boolean };
export const VISA_STATUSES = ["Потрібна віза", "Ми подали", "Подався сам", "Не потрібна"];
const plan = (m: Member, k: "advance" | "second" | "final", f: "amount" | "due") => m.plan?.[k]?.[f] ?? null;
const COLS: Col[] = [
  { key: "contractNo", label: "№ договору", get: (m) => m.contractNo },
  { key: "contractDate", label: "Дата договору", get: (m) => m.contractDate, date: true },
  { key: "name", label: "П.І.Б туриста", get: (m) => m.name, wide: true },
  { key: "role", label: "Роль", get: (m) => m.role },
  { key: "birthDate", label: "Дата народження", get: (m) => m.birthDate, date: true },
  { key: "payer", label: "Платник / батьки", get: (m) => m.payerName },
  { key: "phone", label: "Телефон", get: (m) => m.phone },
  { key: "telegram", label: "Телеграм", get: (m) => m.telegram },
  { key: "instagram", label: "Instagram", get: (m) => m.instagram },
  { key: "passport", label: "Паспорт", get: (m) => [m.passport?.series, m.passport?.number].filter(Boolean).join(" ") || null },
  { key: "latin", label: "ПІБ латиницею", get: (m) => m.passport?.fullNameLatin ?? null },
  { key: "passportValid", label: "Паспорт до", get: (m) => m.passportValidUntil, date: true },
  { key: "manager", label: "Менеджер", get: (m) => m.managerName },
  { key: "account", label: "Рахунок", get: (m) => m.account },
  { key: "seats", label: "Місць", get: (m) => m.seats },
  { key: "price", label: "Вартість, €", get: (m) => m.priceEur, money: true },
  { key: "scheme", label: "Схема оплати", get: (m) => m.paymentScheme },
  { key: "advPlan", label: "Аванс план, €", get: (m) => plan(m, "advance", "amount"), money: true },
  { key: "secPlan", label: "2-й план, €", get: (m) => plan(m, "second", "amount"), money: true },
  { key: "secDue", label: "2-й строк", get: (m) => plan(m, "second", "due"), date: true },
  { key: "finPlan", label: "Фінал план, €", get: (m) => plan(m, "final", "amount"), money: true },
  { key: "finDue", label: "Фінал строк", get: (m) => plan(m, "final", "due"), date: true },
  { key: "paid", label: "Сплачено, €", get: (m) => m.paidEur, money: true },
  { key: "balance", label: "Залишок, €", get: (m) => m.balanceEur, money: true },
  { key: "status", label: "Статус", get: (m) => m.status },
  { key: "due", label: "Оплатити до", get: (m) => m.dueDate, date: true },
  { key: "visa", label: "Віза", get: (m) => m.visaSubmitted, edit: { field: "visaSubmitted", kind: "visa" } },
  { key: "visaAt", label: "Дата подачі", get: (m) => m.visaSubmittedAt, date: true, edit: { field: "visaSubmittedAt", kind: "date" } },
  { key: "visaOk", label: "Візу отримано", get: (m) => (m.visaReceived ? "так" : null), edit: { field: "visaReceived", kind: "check" } },
  { key: "visaOkAt", label: "Дата отримання", get: (m) => m.visaReceivedAt, date: true, edit: { field: "visaReceivedAt", kind: "date" } },
  { key: "contractUrl", label: "Договір", get: (m) => m.contractUrl, link: true },
  { key: "flyFrom", label: "Звідки летить", get: (m) => m.flyFrom },
  { key: "route", label: "Маршрут", get: (m) => m.route, wide: true },
  { key: "extra", label: "Додаткові дні", get: (m) => m.extraDays },
  { key: "room", label: "Проживання (з ким)", get: (m) => m.accommodation, wide: true },
  { key: "payMethod", label: "Як планує оплатити", get: (m) => m.payMethod },
  { key: "comment", label: "Коментар", get: (m) => m.comment, wide: true },
];

/** Клітинка, що редагується в таблиці: зберігається одразу, без вікон */
function EditCell({ c, m, canEdit, onSaved }: { c: Col; m: Member; canEdit: boolean; onSaved: () => void }) {
  const e = c.edit!;
  const save = async (v: string | boolean | null) => {
    try { await api(`/api/bookings/${m.id}/member`, { method: "PUT", body: { booking: { [e.field]: v } } }); onSaved(); }
    catch (err) { toast((err as ApiError).message, true); }
  };
  const stop = (ev: React.SyntheticEvent) => ev.stopPropagation();
  if (e.kind === "check") return <input type="checkbox" aria-label="Візу отримано" disabled={!canEdit} checked={m.visaReceived} onClick={stop} onChange={(ev) => save(ev.target.checked)} />;
  if (e.kind === "visa") {
    const v = m.visaSubmitted ?? "";
    return (
      <select className="cell-input" aria-label="Віза" disabled={!canEdit} value={v} onClick={stop} onChange={(ev) => save(ev.target.value || null)}>
        <option value="">—</option>
        {[...new Set([...VISA_STATUSES, v].filter(Boolean))].map((x) => <option key={x}>{x}</option>)}
      </select>
    );
  }
  const v = (c.get(m) as string | null)?.slice(0, 10) ?? "";
  return <input type="date" className="cell-input" aria-label={c.label} disabled={!canEdit} value={v} onClick={stop} onChange={(ev) => save(ev.target.value || null)} />;
}

const show = (c: Col, m: Member) => {
  const v = c.get(m);
  if (v == null || v === "") return "";
  if (c.date) return day(String(v));
  if (c.money) return eur(v as string);
  return String(v);
};

/** CSV з роздільником «;» і BOM - Excel відкриває українські літери й колонки правильно */
function download(title: string, rows: Member[]) {
  const esc = (s: string) => (/[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const raw = (c: Col, m: Member) => { const v = c.get(m); if (v == null) return ""; if (c.date) return day(String(v)); return String(v).replace(".", c.money ? "," : "."); };
  const text = [COLS.map((c) => esc(c.label)).join(";"), ...rows.map((m) => COLS.map((c) => esc(raw(c, m))).join(";"))].join("\r\n");
  const url = URL.createObjectURL(new Blob(["﻿" + text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url; a.download = `${title.replace(/[\\/:*?"<>|]/g, " ")}.csv`; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Колір рядка за статусом оплати (запис 103): прострочено - червоний, очікує - жовтий, сплачено - зелений, відміна - сіра й закреслена */
const PAY_CLASS: Record<string, string> = { "Прострочено": "overdue", "Очікує оплати": "waiting", "Оплачено": "paid", "Відміна": "cancelled", "Дитина": "child" };

/** Картка виїзду (запис 73): усі туристи з усіма полями, як аркуш «Бронювання»; сортування і вивантаження в Excel */
export function DepartureScreen({ id }: { id: string }) {
  const tabs = useTabs();
  const { data: deps } = useData<Dep[]>("/api/departures");
  const { data, reload } = useData<Member[]>(`/api/departures/${id}/travellers`, 60000);
  const me = useMe();
  const active = useActive();
  const canEdit = canDo(me, "bookings", "edit");
  const [sort, setSort] = useStored<{ key: string; dir: 1 | -1 }>("crm.dep.sort", { key: "contractNo", dir: 1 });
  const [showCancelled, setShowCancelled] = useState(false);
  const [deals, setDeals] = useState(false);
  const [view, setView] = useState<"people" | "missing" | "invite">("people");
  // Прийшли з «Не готові» у списку виїздів
  useEffect(() => { if (active && new URLSearchParams(window.location.search).get("view") === "missing") setView("missing"); }, [active]);
  const dep = deps?.find((d) => d.departure.id === id);
  const rows = useMemo(() => {
    const col = COLS.find((c) => c.key === sort.key) ?? COLS[0]!;
    const list = (data ?? []).filter((m) => showCancelled || m.status !== "Відміна");
    const val = (m: Member) => { const v = col.get(m); return v == null || v === "" ? null : col.money ? Number(v) : col.key === "contractNo" ? Number(v) || String(v) : v; };
    return [...list].sort((a, b) => {
      const x = val(a), y = val(b);
      if (x == null) return 1; if (y == null) return -1;
      return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "uk")) * sort.dir;
    });
  }, [data, sort, showCancelled]);
  const cancelled = (data ?? []).filter((m) => m.status === "Відміна").length;
  const people = (data ?? []).filter((m) => m.status !== "Відміна");
  const tripEnd = dep?.departure.endDate ?? dep?.departure.startDate ?? null;
  const notReady = people.filter((m) => Object.keys(gapsOf(m, tripEnd)).length > 0).length;
  const title = dep?.departure.title ?? "Виїзд";

  return (
    <div className="page page-wide">
      <div className="page-head">
        <div style={{ minWidth: 0, flex: 1 }}>
          <div className="crumbs"><Link href="/departures">Виїзди</Link>{dep?.direction ? ` / ${dep.direction}` : ""}</div>
          <h1 className="ellipsis">{title}</h1>
        </div>
        <div className="seg">
          <button className={view === "people" ? "on" : ""} onClick={() => setView("people")}>Туристи</button>
          <button className={view === "missing" ? "on" : ""} onClick={() => setView("missing")}>Чого не вистачає{notReady ? ` · ${notReady}` : ""}</button>
          {canDo(me, "deals") && <button className={view === "invite" ? "on" : ""} onClick={() => setView("invite")}>Кого запросити</button>}
        </div>
        <button className="btn btn-ghost" onClick={() => setDeals(true)}>Угоди виїзду</button>
        <button className="btn" disabled={!rows.length} onClick={() => download(title, rows)}>Завантажити для Excel</button>
      </div>
      {dep && (
        <div className="dep-stats">
          <div><span className="small muted">Людей</span><b>{people.length}{dep.departure.seatLimit ? <span className="muted"> з {dep.departure.seatLimit}</span> : null}</b></div>
          {dep.departure.seatLimit ? <div><span className="small muted">Вільно місць</span><b>{Math.max(0, dep.departure.seatLimit - dep.booked)}</b></div> : null}
          <div><span className="small muted">Дітей</span><b>{people.filter((m) => m.status === "Дитина").length}</b></div>
          <div><span className="small muted">Сплачено</span><b>{eur(dep.paidEur)}</b></div>
          <div><span className="small muted">{Number(dep.expectedEur) < 0 ? "Переплата" : "Ще очікуємо"}</span><b>{eur(Math.abs(Number(dep.expectedEur)))}</b></div>
          <div><span className="small muted">Віз отримано</span><b>{people.filter((m) => m.visaReceived).length} з {people.filter((m) => m.visaSubmitted !== "Не потрібна").length}</b></div>
          <div><span className="small muted">Цікавляться</span><b>{dep.openDeals}</b></div>
        </div>
      )}
      {view === "invite" ? <InviteList departureId={id} /> : view === "missing" ? <MissingList people={people} tripEnd={tripEnd} loading={!data} canEdit={canEdit} onSaved={reload} /> : <>
      <div className="zone-legend small">
        <span><i className="zone-dot pay-overdue" />прострочено</span><span><i className="zone-dot pay-waiting" />очікує оплати</span>
        <span><i className="zone-dot pay-paid" />сплачено</span><span><i className="zone-dot pay-cancelled" />відміна</span>
        {rows.some((m) => m.mismatch) && <span><i className="zone-dot mismatch-dot" />розбіжність з таблицею ({rows.filter((m) => m.mismatch).length})</span>}
      </div>
      {cancelled > 0 && (
        <label className="check-line" style={{ marginBottom: 12 }}>
          <input type="checkbox" checked={showCancelled} onChange={(e) => setShowCancelled(e.target.checked)} /> Показати відмінені ({cancelled})
        </label>
      )}
      {!data ? <div className="muted">Завантаження…</div> : rows.length === 0 ? <Empty>На цей виїзд ще немає туристів</Empty> : (
        <div className="sheet-wrap">
          <table className="table sheet">
            <thead>
              <tr>
                <th className="sticky-col">#</th>
                {COLS.map((c) => (
                  <th key={c.key} className={c.money ? "num" : c.key === "name" ? "sticky-name" : undefined} aria-sort={sort.key === c.key ? (sort.dir === 1 ? "ascending" : "descending") : "none"}>
                    <button className="th-sort" onClick={() => setSort({ key: c.key, dir: sort.key === c.key ? (sort.dir === 1 ? -1 : 1) : 1 })}>
                      {c.label}{sort.key === c.key ? (sort.dir === 1 ? " ↑" : " ↓") : ""}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((m, i) => (
                <tr key={m.id} className={`clickable pay-row pay-${PAY_CLASS[m.status] ?? "none"} ${m.mismatch ? "row-mismatch" : ""}`} title={m.mismatch ? `Розбіжність з таблицею: ${m.mismatch}` : `${m.status}. Відкрити угоду`}
                  onClick={() => m.dealId && m.dealClientId ? tabs.open(m.dealClientId, m.dealClientName ?? m.name, { deal: m.dealId }) : tabs.open(m.clientId, m.name)}>
                  <td className="sticky-col muted">{i + 1}</td>
                  {COLS.map((c) => (
                    <td key={c.key} className={[c.money ? "num" : "", c.wide ? "wide" : "", c.key === "name" ? "sticky-name" : "", c.key === "passportValid" && passportSoon(m.passportValidUntil) ? "warn" : "", c.key === "balance" && Number(m.balanceEur) > 0 ? "due" : ""].join(" ").trim() || undefined}>
                      {c.edit ? <EditCell c={c} m={m} canEdit={canEdit} onSaved={reload} />
                        : c.link && m.contractUrl ? <a href={m.contractUrl} target="_blank" rel="noreferrer" className="link-accent" onClick={(ev) => ev.stopPropagation()}>Відкрити ↗</a>
                        : show(c, m)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      </>}
      {deals && <DepartureDealsModal id={id} title={title} onClose={() => setDeals(false)} />}
    </div>
  );
}
