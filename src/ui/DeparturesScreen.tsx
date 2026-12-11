"use client";
import { useState } from "react";
import { Empty } from "./components";
import { DepartureDealsModal } from "./DashboardScreen";
import { eur } from "./format";
import { useData } from "./useData";

type Row = {
  departure: { id: string; code: string; title: string; startDate: string | null; endDate: string | null; seatLimit: number | null; priceEur: string | null; advanceEur: string | null; fullPaymentDaysBefore: number | null; status: string | null };
  direction: string | null; openDeals: number; wonDeals: number; booked: number; fromBookings: boolean; paidEur: string; expectedEur: string;
};
const fmt = (d: string | null) => (d ? new Date(d).toLocaleDateString("uk-UA", { day: "numeric", month: "short", year: "numeric" }) : "—");

/** Виїзди: дати, місця, ціна, скільки заявок і продажів. Броні й оплати - наступний модуль. */
export function DeparturesScreen() {
  const { data } = useData<Row[]>("/api/departures", 60000);
  const today = new Date().toISOString().slice(0, 10);
  const upcoming = (data ?? []).filter((r) => !r.departure.endDate || r.departure.endDate >= today);
  const past = (data ?? []).filter((r) => r.departure.endDate && r.departure.endDate < today);
  return (
    <div className="page">
      <div className="page-head"><h1>Виїзди</h1></div>
      {!data ? <div className="muted">Завантаження…</div> : data.length === 0 ? <Empty>Виїздів ще немає. Вони підтягнуться з таблиці бронювань під час перенесення даних.</Empty> : (
        <>
          <div className="dep-grid">{upcoming.map((r) => <DepCard key={r.departure.id} r={r} />)}</div>
          {past.length > 0 && <><h3 style={{ margin: "32px 0 12px" }} className="muted">Минулі</h3><div className="dep-grid">{past.map((r) => <DepCard key={r.departure.id} r={r} />)}</div></>}
        </>
      )}
    </div>
  );
}

function DepCard({ r }: { r: Row }) {
  const [open, setOpen] = useState(false);
  const d = r.departure;
  const limit = d.seatLimit ?? 0;
  // Місця рахуємо з броней (як «Заброньовано місць» у таблиці); без броней - за успішними угодами
  const sold = r.fromBookings ? r.booked : r.wonDeals;
  const pct = limit ? Math.min(100, Math.round((sold / limit) * 100)) : 0;
  return (
    <div className="card clickable" style={{ cursor: "pointer" }} onClick={() => setOpen(true)} title="Список угод виїзду">
      {open && <span onClick={(e) => e.stopPropagation()}><DepartureDealsModal id={d.id} title={d.title} onClose={() => setOpen(false)} /></span>}
      <div className="small muted">{r.direction ?? "Напрямок не вказано"}</div>
      <h3 style={{ margin: "4px 0 8px" }}>{d.title}</h3>
      <div className="small">{fmt(d.startDate)} - {fmt(d.endDate)}</div>
      <div className="meter" style={{ margin: "14px 0 6px" }}><span style={{ width: `${pct}%` }} /></div>
      <div className="small" style={{ display: "flex", justifyContent: "space-between" }}>
        <span><b>{sold}</b>{limit ? ` з ${limit}` : ""} продано</span>
        <span className="muted">{r.openDeals} в роботі</span>
      </div>
      <dl className="kv" style={{ marginTop: 14 }}>
        <dt>Ціна</dt><dd>{eur(d.priceEur)}</dd>
        <dt>Аванс</dt><dd>{eur(d.advanceEur)}</dd>
        {r.fromBookings && <><dt>Сплачено</dt><dd>{eur(r.paidEur)}</dd><dt>Ще очікуємо</dt><dd>{eur(r.expectedEur)}</dd></>}
        {d.fullPaymentDaysBefore != null && <><dt>Повна оплата</dt><dd>за {d.fullPaymentDaysBefore} днів до старту</dd></>}
        {d.status && <><dt>Статус</dt><dd>{d.status}</dd></>}
      </dl>
    </div>
  );
}
