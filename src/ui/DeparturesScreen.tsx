"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Empty } from "./components";
import { eur } from "./format";
import { useData } from "./useData";
import { ZONE_LABEL, zoneOf, type Zone } from "../lib/zones";

type Row = {
  departure: { id: string; code: string; title: string; startDate: string | null; endDate: string | null; seatLimit: number | null; priceEur: string | null; advanceEur: string | null; fullPaymentDaysBefore: number | null; status: string | null };
  direction: string | null; openDeals: number; wonDeals: number; booked: number; fromBookings: boolean; paidEur: string; expectedEur: string;
  gaps: { notReady: number; people: number } | null;
};

const dm = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}`;
const range = (a: string | null, b: string | null) => (a ? `${dm(a)} - ${b ? `${dm(b)}.${b.slice(0, 4)}` : "?"}` : "дати не вказано");

/** Виїзди хронологічним списком з кольором заповнення (запис 102). Рядок відкриває таблицю бронювань виїзду */
export function DeparturesScreen() {
  const { data } = useData<Row[]>("/api/departures", 60000);
  const [showPast, setShowPast] = useState(false);
  const today = new Date().toISOString().slice(0, 10);
  const all = data ?? [];
  const upcoming = all.filter((r) => !r.departure.endDate || r.departure.endDate >= today)
    .sort((a, b) => (a.departure.startDate ?? "9999").localeCompare(b.departure.startDate ?? "9999"));
  const past = all.filter((r) => r.departure.endDate && r.departure.endDate < today)
    .sort((a, b) => (b.departure.startDate ?? "").localeCompare(a.departure.startDate ?? ""));
  const counts = upcoming.reduce((m, r) => { const z = zoneOf(r.departure, sold(r), today); m[z] = (m[z] ?? 0) + 1; return m; }, {} as Partial<Record<Zone, number>>);
  return (
    <div className="page page-wide">
      <div className="page-head"><h1>Виїзди</h1></div>
      {!data ? <div className="muted">Завантаження…</div> : data.length === 0 ? <Empty>Виїздів ще немає</Empty> : (
        <>
          <div className="zone-legend small">
            {(["red", "yellow", "green", "grey"] as Zone[]).map((z) => (
              <span key={z}><i className={`zone-dot zone-${z}`} />{ZONE_LABEL[z]}{z !== "grey" && counts[z] ? ` · ${counts[z]}` : ""}</span>
            ))}
          </div>
          <DepTable rows={upcoming} today={today} />
          {past.length > 0 && (
            <div style={{ marginTop: 24 }}>
              <button className="btn btn-sm btn-ghost" onClick={() => setShowPast(!showPast)} aria-expanded={showPast}>
                {showPast ? "Сховати минулі" : `Минулі виїзди · ${past.length}`}
              </button>
              {showPast && <div style={{ marginTop: 10 }}><DepTable rows={past} today={today} /></div>}
            </div>
          )}
        </>
      )}
    </div>
  );
}

// Місця рахуємо з броней (як «Заброньовано місць» у таблиці); без броней - за успішними угодами
const sold = (r: Row) => (r.fromBookings ? r.booked : r.wonDeals);

function DepTable({ rows, today }: { rows: Row[]; today: string }) {
  const router = useRouter();
  if (!rows.length) return <Empty>Майбутніх виїздів немає.</Empty>;
  return (
    <div className="sheet-wrap">
      <table className="table dep-list">
        <thead>
          <tr>
            <th>Дати</th><th>Виїзд</th><th className="num">Місця</th><th className="num">Вільно</th><th className="num">Цікавляться</th>
            <th className="num">Ціна</th><th className="num">Сплачено</th><th className="num">Ще очікуємо</th><th>Документи й оплата</th><th>Статус</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const d = r.departure;
            const n = sold(r);
            const limit = d.seatLimit ?? 0;
            const zone = zoneOf(d, n, today);
            const onTour = !!d.startDate && !!d.endDate && d.startDate <= today && d.endDate >= today;
            const expected = Number(r.expectedEur);
            const open = () => router.push(`/departures/${d.id}`);
            return (
              <tr key={d.id} className={`clickable zone-row zone-${zone}`} onClick={open} title={ZONE_LABEL[zone]}>
                <td style={{ whiteSpace: "nowrap" }}>{range(d.startDate, d.endDate)}</td>
                <td className="wide">
                  <a href={`/departures/${d.id}`} onClick={(e) => { e.preventDefault(); open(); }} className="dep-title">{r.direction ?? d.title}</a>
                </td>
                <td className="num" style={{ whiteSpace: "nowrap" }}><b>{n}</b>{limit ? <span className="muted"> з {limit}</span> : null}</td>
                <td className="num">{limit ? Math.max(0, limit - n) : "—"}</td>
                <td className="num">{r.openDeals || <span className="muted">—</span>}</td>
                <td className="num">{eur(d.priceEur)}</td>
                <td className="num">{r.fromBookings ? eur(r.paidEur) : "—"}</td>
                <td className="num">{r.fromBookings ? (expected < 0 ? <span title="Переплата">−{eur(-expected)}</span> : eur(expected)) : "—"}</td>
                <td>{!r.gaps ? <span className="muted">—</span> : r.gaps.notReady === 0 ? <span className="paid-ok">усі готові</span>
                  : <a className="link-accent nowrap" href={`/departures/${d.id}?view=missing`} title="Чого не вистачає" onClick={(e) => { e.preventDefault(); e.stopPropagation(); router.push(`/departures/${d.id}?view=missing`); }}>не готові {r.gaps.notReady} з {r.gaps.people}</a>}</td>
                <td>{onTour ? <span className="pill pill-accent">Зараз у турі</span> : d.status ?? ""}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
