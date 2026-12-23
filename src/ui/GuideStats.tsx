"use client";
import { Empty } from "./components";
import { eur, num, pct } from "./format";
import { useData } from "./useData";

type Row = { id: string; country: string; title: string | null; slug: string; keywords: string[]; direction: string | null;
  requested: number; sent: number; opened: number; people: number; deals: number; bookings: number; revenue: number };


/**
 * «Аналітика → Гайди» (запис 127): по кожному гайду за період - скільки людей запросили (кодове слово), кому пішло посилання,
 * скільки разів відкрили, скільки з цих людей мають угоду і внесли аванс після гайду.
 */
export function GuideStatsPanel({ from, to }: { from: string; to: string }) {
  const { data } = useData<Row[]>(`/api/analytics/guides?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
  if (!data) return <div className="muted">Завантаження…</div>;
  if (data.length === 0) return <Empty>Гайдів ще немає</Empty>;
  const t = data.reduce((a, r) => ({ requested: a.requested + r.requested, sent: a.sent + r.sent, opened: a.opened + r.opened, people: a.people + r.people,
    deals: a.deals + r.deals, bookings: a.bookings + r.bookings, revenue: a.revenue + Number(r.revenue) }),
    { requested: 0, sent: 0, opened: 0, people: 0, deals: 0, bookings: 0, revenue: 0 });
  return (
    <>
      <div className="stats-row">
        <div className="card"><div className="small muted">Запросили гайд</div><div className="stat">{num(t.requested)}</div></div>
        <div className="card"><div className="small muted">Надіслано</div><div className="stat">{num(t.sent)}</div><div className="small muted">відкривань {num(t.opened)}</div></div>
        <div className="card"><div className="small muted">Угод після гайду</div><div className="stat">{num(t.deals)}</div></div>
        <div className="card"><div className="small muted">Броней після гайду</div><div className="stat">{num(t.bookings)}</div><div className="small muted">{eur(t.revenue)} · {pct(t.bookings, t.people)} людей</div></div>
      </div>
      <div className="card" style={{ marginTop: 16 }}>
        <h3 style={{ marginBottom: 12 }}>По кожному гайду</h3>
        <table className="table">
          <thead><tr>
            <th>Гайд</th><th>Напрямок</th>
            <th className="num">Запросили</th>
            <th className="num">Надіслано</th>
            <th className="num">Відкривань</th>
            <th className="num">Угод після гайду</th>
            <th className="num">Броней</th>
            <th className="num">Конверсія в бронь</th><th className="num">Сума броней</th>
          </tr></thead>
          <tbody>
            {data.map((r) => (
              <tr key={r.id}>
                <td><b>{r.country}</b>{r.title ? ` · ${r.title}` : ""}
                  <div className="small muted">{r.keywords.length ? r.keywords.join(", ") : "без кодових слів"}</div></td>
                <td className="muted">{r.direction ?? "—"}</td>
                <td className="num">{num(r.requested)}</td><td className="num">{num(r.sent)}</td><td className="num">{num(r.opened)}</td><td className="num">{num(r.deals)}</td><td className="num">{num(r.bookings)}</td>
                <td className="num">{pct(r.bookings, r.people)}</td><td className="num">{eur(r.revenue)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
