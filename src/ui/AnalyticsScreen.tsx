"use client";
import { useState } from "react";
import { Empty } from "./components";
import { usePeriod } from "./DashboardScreen";
import { FilterButton, PeriodPicker, fq, type Filter } from "./FilterPanel";
import { GuideStatsPanel } from "./GuideStats";
import { eur, minutes, num, pct } from "./format";
import { INQUIRY } from "./labels";
import { MarketingPanel } from "./MarketingPanel";
import { PathFunnel } from "./PathFunnel";
import type { Pipeline } from "./types";
import { useData, useRef0, useStored } from "./useData";

type SrcRow = { key: string | null; deals: number; won: number; lost: number; repeat: number; revenue_eur: string; avg_first_response_min: number | null };
type Sub = { subscribed: number; wrote: number; bought: number };
type Funnel = { code: string; name: string; sort: number; deals: number }[];

const GROUPS: Record<string, string> = {
  inquiry_type: "Тип звернення", audience: "Аудиторія", campaign: "Кампанія", adset: "Група оголошень", ad: "Оголошення",
  direction: "Напрямок", geo: "Гео", utm_source: "UTM source", utm_medium: "UTM medium", utm_campaign: "UTM campaign", utm_content: "UTM content",
  manager: "Менеджер", channel: "Канал (акаунт)", pipeline: "Воронка",
};
const AUD: Record<string, string> = { cold: "Холодна", retarget: "Ретаргет", lookalike: "Схожа", other: "Інша" };
/** Конверсія; якщо продажів більше, ніж нових угод (продали угоди минулих періодів), відсоток не має сенсу */

const TABS = [["marketing", "Маркетинг"], ["path", "Воронка"], ["sources", "Джерела"], ["guides", "Гайди"]] as const;

/** Аналітика: звідки приходять заявки і що з них купують, конверсія підписок, воронка зараз */
export function AnalyticsScreen() {
  const [period, setPeriod] = usePeriod();
  const [tab, setTab] = useStored<"marketing" | "path" | "sources" | "guides">("analytics.tab", "marketing");
  return (
    <div className="page">
      <div className="page-head">
        <h1>Аналітика</h1>
        <div className="spacer" />
        <PeriodPicker from={period.from} to={period.to} onChange={setPeriod} />
      </div>
      <div className="tabs" role="tablist">
        {TABS.map(([k, v]) => <button key={k} role="tab" aria-selected={tab === k} className={`tab ${tab === k ? "active" : ""}`} onClick={() => setTab(k)}>{v}</button>)}
      </div>
      {tab === "marketing" ? <MarketingPanel from={period.from} to={period.to} /> : tab === "path" ? <PathFunnel from={period.from} to={period.to} />
        : tab === "guides" ? <GuideStatsPanel from={period.from} to={period.to} /> : <SourcesPanel period={period} />}
    </div>
  );
}

function SourcesPanel({ period }: { period: { from: string; to: string } }) {
  const [filter, setFilter] = useState<Filter>({});
  const [groupBy, setGroupBy] = useState("inquiry_type");
  const [pipe, setPipe] = useState("main");
  const pipelines = useRef0<Pipeline[]>("/api/pipelines");
  const range = `from=${encodeURIComponent(period.from)}&to=${encodeURIComponent(period.to)}`;
  const { data: rows } = useData<SrcRow[]>(`/api/analytics/sources?groupBy=${groupBy}&${range}&f=${fq(filter)}`);
  const { data: sub } = useData<Sub>(`/api/analytics/subscriptions?${range}`);
  const { data: funnel } = useData<Funnel>(`/api/analytics/funnel?pipeline=${pipe}`);
  const total = (rows ?? []).reduce((a, r) => ({ deals: a.deals + r.deals, won: a.won + r.won, rev: a.rev + Number(r.revenue_eur) }), { deals: 0, won: 0, rev: 0 });
  const label = (k: string | null) => (k == null ? "Не визначено" : groupBy === "inquiry_type" ? INQUIRY[k] ?? k : groupBy === "audience" ? AUD[k] ?? k : k);
  const maxF = Math.max(1, ...(funnel ?? []).map((f) => f.deals));

  return (
    <>
      <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 12 }}>
        <FilterButton value={filter} onChange={setFilter} fields={["source", "direction", "tags", "responsible", "platforms", "utm", "status"]} />
      </div>

      <div className="stats-row">
        <div className="card"><div className="small muted">Нових угод</div><div className="stat">{num(total.deals)}</div></div>
        <div className="card"><div className="small muted">Успішних</div><div className="stat">{num(total.won)}</div><div className="small muted">конверсія {pct(total.won, total.deals)}</div></div>
        <div className="card"><div className="small muted">Виручка</div><div className="stat">{eur(total.rev)}</div></div>
        <div className="card"><div className="small muted">Підписки → написали → купили</div>
          <div className="stat">{sub ? `${num(sub.subscribed)} → ${num(sub.wrote)} → ${num(sub.bought)}` : "…"}</div>
          {sub && <div className="small muted">написали {pct(sub.wrote, sub.subscribed)}, купили {pct(sub.bought, sub.subscribed)}</div>}
        </div>
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <div className="card-head">
          <h3>Джерела заявок</h3>
          <select className="select sm" style={{ width: 220 }} value={groupBy} onChange={(e) => setGroupBy(e.target.value)}>
            {Object.entries(GROUPS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </div>
        {!rows ? <div className="muted">Завантаження…</div> : rows.length === 0 ? <Empty>За цей період заявок немає</Empty> : (
          <table className="table">
            <thead><tr><th>{GROUPS[groupBy]}</th><th className="num">Угод</th><th className="num">Успішних</th><th className="num">Конверсія</th><th className="num">Відмов</th><th className="num">Повторних</th><th className="num">Виручка</th><th className="num">Перша відповідь</th></tr></thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={`${r.key}-${i}`}>
                  <td><b>{label(r.key)}</b></td><td className="num">{num(r.deals)}</td><td className="num">{num(r.won)}</td><td className="num">{pct(r.won, r.deals)}</td><td className="num">{num(r.lost)}</td><td className="num">{num(r.repeat)}</td>
                  <td className="num">{eur(r.revenue_eur)}</td><td className="num muted">{r.avg_first_response_min != null ? minutes(Math.round(r.avg_first_response_min)) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <div className="card-head">
          <h3>Угоди на етапах зараз</h3>
          <select className="select sm" style={{ width: 220 }} value={pipe} onChange={(e) => setPipe(e.target.value)}>
            {pipelines?.map((p) => <option key={p.code} value={p.code}>{p.name}</option>)}
          </select>
        </div>
        {funnel?.map((f) => (
          <div key={f.code} className="funnel-row">
            <span className="ellipsis">{f.name}</span>
            <div className="bar"><span style={{ width: `${(f.deals / maxF) * 100}%` }} /></div>
            <b>{num(f.deals)}</b>
          </div>
        ))}
      </div>
    </>
  );
}
