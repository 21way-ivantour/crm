"use client";
import { useState } from "react";
import { Empty, Modal } from "./components";
import { PeriodPicker } from "./FilterPanel";
import { eur, num, pct } from "./format";
import { useTabs } from "./Shell";
import { StarredList } from "./Stars";
import type { Direction, Pipeline } from "./types";
import { useData, useRef0 } from "./useData";

type Dash = {
  byDirection: { id: string | null; name: string; inquiries: number; deals: number; won: number; revenue: string; open_now: number }[];
  funnel: { id: string; name: string; color: string | null; kind: "open" | "won" | "lost"; sort: number; now: number; reached: number }[];
  cohort: number;
  cohortSold?: number;
  departures: { id: string; title: string; start_date: string | null; end_date: string | null; seat_limit: number | null; direction: string | null; won: number; open: number }[];
};
type DepDeal = { deal: { id: string; clientId: string; status: string; amountEur: string | null; createdAt: string }; clientName: string; stageName: string; stageColor: string | null };

/** Конверсія; якщо продажів більше, ніж нових угод (продали угоди минулих періодів), відсоток не має сенсу */

/** Період за замовчуванням: останні 30 днів, межі - початок і кінець дня в часовому поясі користувача */
export function usePeriod(days = 30) {
  const [p, setP] = useState(() => {
    const to = new Date(); to.setHours(23, 59, 59, 999);
    const from = new Date(to.getTime() - days * 86400000 + 1); from.setHours(0, 0, 0, 0);
    return { from: from.toISOString(), to: to.toISOString() };
  });
  return [p, (from?: string, to?: string) => setP({ from: from ?? p.from, to: to ?? p.to })] as const;
}

/** Головний дашборд (запис 17): напрямки, воронка «зараз» і «за період», набір виїздів */
export function DashboardScreen() {
  const [period, setPeriod] = usePeriod();
  const [pipe, setPipe] = useState("main");
  const [dir, setDir] = useState("");
  const pipelines = useRef0<Pipeline[]>("/api/pipelines");
  const directions = useRef0<Direction[]>("/api/directions");
  const { data } = useData<Dash>(`/api/dashboard?from=${encodeURIComponent(period.from)}&to=${encodeURIComponent(period.to)}&pipeline=${pipe}${dir ? `&direction=${dir}` : ""}`, 60000);
  const [dep, setDep] = useState<Dash["departures"][number] | null>(null);
  const tot = (data?.byDirection ?? []).reduce((a, r) => ({ inq: a.inq + r.inquiries, deals: a.deals + r.deals, won: a.won + r.won, rev: a.rev + Number(r.revenue), open: a.open + r.open_now }), { inq: 0, deals: 0, won: 0, rev: 0, open: 0 });
  const maxNow = Math.max(1, ...(data?.funnel ?? []).map((f) => f.now));

  return (
    <div className="page">
      <div className="page-head">
        <h1>Головна</h1>
        <div className="spacer" />
        <PeriodPicker from={period.from} to={period.to} onChange={setPeriod} />
      </div>

      <div className="stats-row">
        <div className="card"><div className="small muted">Звернень</div><div className="stat">{num(tot.inq)}</div></div>
        <div className="card"><div className="small muted">Нових угод</div><div className="stat">{num(tot.deals)}</div></div>
        <div className="card"><div className="small muted">Продажів (з авансом)</div><div className="stat">{num(tot.won)}</div></div>
        <div className="card"><div className="small muted">Виручка</div><div className="stat">{eur(tot.rev)}</div></div>
      </div>

      <StarredList />

      <div className="card" style={{ marginTop: 16 }}>
        <h3 style={{ marginBottom: 12 }}>По напрямках</h3>
        {!data ? <div className="muted">Завантаження…</div> : data.byDirection.length === 0 ? <Empty>За цей період даних немає</Empty> : (
          <table className="table">
            <thead><tr><th>Напрямок</th><th className="num">Звернень</th><th className="num">Нових угод</th><th className="num">Продажів</th><th className="num">Конверсія</th><th className="num">Виручка</th><th className="num">Відкриті зараз</th></tr></thead>
            <tbody>
              {[...data.byDirection].sort((a, b) => Number(!a.id) - Number(!b.id)).map((r) => (
                <tr key={r.id ?? "none"} className="clickable" onClick={() => setDir(r.id ?? "none")}>
                  <td><b>{r.name}</b></td><td className="num">{num(r.inquiries)}</td><td className="num">{num(r.deals)}</td><td className="num">{num(r.won)}</td><td className="num">{pct(r.won, r.deals)}</td><td className="num">{eur(r.revenue)}</td><td className="num">{num(r.open_now)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <div className="card-head">
          <h3>Угоди на етапах зараз</h3>
          <select className="select sm" style={{ width: 200 }} value={pipe} onChange={(e) => setPipe(e.target.value)} aria-label="Воронка">
            {pipelines?.map((p) => <option key={p.code} value={p.code}>{p.name}</option>)}
          </select>
          <select className="select sm" style={{ width: 200 }} value={dir} onChange={(e) => setDir(e.target.value)} aria-label="Напрямок">
            <option value="">Усі напрямки</option>
            {directions?.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            <option value="none">Не визначено</option>
          </select>
        </div>
        {/* Запис 24: одна смуга - скільки угод на етапі зараз; конверсія - окремим блоком */}
        {data?.funnel.filter((f) => f.kind === "open" || f.now > 0).map((f) => (
          <div key={f.id} className="funnel-row">
            <span className="ellipsis" style={{ display: "flex", gap: 6, alignItems: "center" }}><span className="dot" style={{ background: f.color ?? "var(--muted)" }} />{f.name}</span>
            <div className="bar"><span style={{ width: `${(f.now / maxNow) * 100}%` }} /></div>
            <b>{num(f.now)}</b>
          </div>
        ))}
        {data && (
          <div className="conv-block">
            <div style={{ fontWeight: 600, marginBottom: 8 }}>Конверсія в аванс за період</div>
            <div className="conv-row">
              <span style={{ minWidth: 188 }}>{num(data.cohortSold ?? 0)} з {num(data.cohort)} нових угод</span>
              <div className="bar"><span style={{ width: `${data.cohort ? Math.min(100, ((data.cohortSold ?? 0) / data.cohort) * 100) : 0}%` }} /></div>
              <b style={{ minWidth: 48, textAlign: "right" }}>{pct(data.cohortSold ?? 0, data.cohort)}</b>
            </div>
          </div>
        )}
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <h3 style={{ marginBottom: 12 }}>Набір на виїзди</h3>
        {!data ? null : data.departures.length === 0 ? <Empty>Найближчих виїздів немає</Empty> : (
          <div className="grid-2" style={{ gap: 12, gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))" }}>
            {data.departures.map((d) => (
              <div key={d.id} className="card clickable" style={{ padding: 14, cursor: "pointer" }} onClick={() => setDep(d)}>
                <div style={{ fontWeight: 600 }} className="ellipsis">{d.title}</div>
                <div className="small muted">{d.direction ?? "—"}{d.start_date ? ` · ${new Date(d.start_date).toLocaleDateString("uk-UA")}` : ""}</div>
                <div className="meter" style={{ marginTop: 10 }}><span style={{ width: `${d.seat_limit ? Math.min(100, (d.won / d.seat_limit) * 100) : 0}%` }} /></div>
                <div className="small" style={{ marginTop: 6 }}>Продано {d.won}{d.seat_limit ? ` з ${d.seat_limit}` : ""} · в роботі {d.open}</div>
              </div>
            ))}
          </div>
        )}
      </div>
      {dep && <DepartureDealsModal id={dep.id} title={dep.title} onClose={() => setDep(null)} />}
    </div>
  );
}

/** Список угод виїзду (запис 12): клік відкриває робоче місце клієнта */
export function DepartureDealsModal({ id, title, onClose }: { id: string; title: string; onClose: () => void }) {
  const tabs = useTabs();
  const { data } = useData<DepDeal[]>(`/api/departures/${id}/deals`);
  return <DepDealsList title={title} data={data} onClose={onClose} onOpen={(d) => { tabs.open(d.deal.clientId, d.clientName, { deal: d.deal.id }); onClose(); }} />;
}

function DepDealsList({ title, data, onClose, onOpen }: { title: string; data: DepDeal[] | null; onClose: () => void; onOpen: (d: DepDeal) => void }) {
  const st = (s: string) => (s === "won" ? "Успішна" : s === "lost" ? "Відмова" : "Відкрита");
  return (
    <Modal title={title} onClose={onClose} wide>
      {!data ? <div className="muted">Завантаження…</div> : data.length === 0 ? <Empty>До цього виїзду ще не привʼязано угод</Empty> : (
        <table className="table">
          <thead><tr><th>Клієнт</th><th>Етап</th><th>Стан</th><th className="num">Сума</th></tr></thead>
          <tbody>
            {data.map((d) => (
              <tr key={d.deal.id} className="clickable" onClick={() => onOpen(d)}>
                <td><span className="link-accent">{d.clientName}</span></td>
                <td><span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}><span className="dot" style={{ background: d.stageColor ?? "var(--muted)" }} />{d.stageName}</span></td>
                <td>{st(d.deal.status)}</td><td className="num">{eur(d.deal.amountEur)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Modal>
  );
}
