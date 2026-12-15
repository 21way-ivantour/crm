"use client";
import { useMemo, useState } from "react";
import { Empty, Icon } from "./components";
import { eur } from "./format";
import { INQUIRY } from "./labels";
import type { Direction } from "./types";
import { useData, useRef0, useStored } from "./useData";

type MRow = {
  key: string | null; label: string; thumbnail?: string | null; permalink?: string | null; status?: string | null;
  spend: number; impressions: number; clicks: number;
  adLeads: number; newLeads: number; returningLeads: number;
  deals: number; qualified: number; bookings: number; adBookings: number; revenue: number; adRevenue: number;
  cpl: number | null; costPerQualified: number | null; costPerBooking: number | null; roas: number | null; conversion: number | null;
};
type MTotal = { spend: number; adLeads: number; newLeads: number; returningLeads: number; deals: number; qualified: number; bookings: number; revenue: number;
  adBookings: number; adRevenue: number; cpl: number | null; costPerQualified: number | null; costPerBooking: number | null; roas: number | null; conversion: number | null };
type Report = { rate: number; rows: MRow[]; total: MTotal; timeline: { day: string; spend: number; leads: number }[] | null };

const ONE: Record<string, string> = { direction: "Напрямок", audience: "Аудиторія", source: "Джерело", campaign: "Кампанія", adset: "Група оголошень", ad: "Креатив" };
const GROUPS: [string, string][] = [
  ["direction", "Напрямки"], ["audience", "Тип аудиторії"], ["source", "Джерело звернення"],
  ["campaign", "Кампанії"], ["adset", "Групи оголошень"], ["ad", "Креативи"],
];
const AUD: Record<string, string> = { cold: "Холодна", retarget: "Ретаргет", lookalike: "Схожа", other: "Інша / не визначено" };
const COLS: { k: keyof MRow; t: string; hint: string; money?: boolean; fmt?: (r: MRow) => string }[] = [
  { k: "spend", t: "Витрати", hint: "Витрати рекламного кабінету за період, EUR", money: true },
  { k: "adLeads", t: "Заявки", hint: "Людина написала з оголошення. Нові - вперше в CRM; повторні - вже були в базі (ретаргет, повторне залучення)",
    fmt: (r) => `${r.adLeads}` },
  { k: "cpl", t: "CPL", hint: "Вартість заявки: витрати / заявки з реклами", money: true },
  { k: "deals", t: "Звернень", hint: "Нові угоди за період з будь-якого джерела (реклама, підписка, органіка, повторні)" },
  { k: "qualified", t: "Кваліф.", hint: "Угоди, що дійшли до кваліфікації або далі" },
  { k: "bookings", t: "Броні", hint: "Угоди періоду з отриманим авансом" },
  { k: "conversion", t: "Конв.", hint: "Броні / звернення", fmt: (r) => (r.conversion == null ? "—" : `${r.conversion}%`) },
  { k: "costPerBooking", t: "CAC", hint: "Вартість броні: витрати / броні, що прийшли з реклами", money: true },
  { k: "adRevenue", t: "Виручка", hint: "Сума броней угод, що прийшли з реклами", money: true },
  { k: "roas", t: "ROAS", hint: "Виручка з реклами / витрати", fmt: (r) => (r.roas == null ? "—" : `${r.roas.toFixed(1)}×`) },
];

const money = (v: number | null | undefined) => (v == null ? "—" : eur(v));

/** Маркетинг і юніт-економіка по напрямках (записи 77-79) */
export function MarketingPanel({ from, to }: { from: string; to: string }) {
  const directions = useRef0<Direction[]>("/api/directions");
  const [dir, setDir] = useStored("mkt.dir", "");
  const [group, setGroup] = useStored("mkt.group", "direction");
  const [sort, setSort] = useState<{ k: keyof MRow; desc: boolean }>({ k: "spend", desc: true });
  const g = dir && group === "direction" ? "audience" : group;
  const url = `/api/analytics/marketing?group=${g}&timeline=1&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}${dir ? `&direction=${dir}` : ""}`;
  const { data, error } = useData<Report>(url);
  const t = data?.total;

  const label = (r: MRow) => (r.key == null ? "Не визначено" : g === "audience" ? AUD[r.key] ?? r.key : g === "source" ? INQUIRY[r.key] ?? r.key : r.label);
  const rows = useMemo(() => {
    const list = [...(data?.rows ?? [])];
    list.sort((a, b) => {
      const x = a[sort.k], y = b[sort.k];
      const nx = typeof x === "number" ? x : x == null ? -Infinity : 0, ny = typeof y === "number" ? y : y == null ? -Infinity : 0;
      return sort.desc ? ny - nx : nx - ny;
    });
    return list;
  }, [data, sort]);
  // Лідери: найдешевша заявка (мін. 3 заявки), найдешевша бронь, найбільше броней
  const best = useMemo(() => {
    const rs = data?.rows ?? [];
    const pick = (f: (r: MRow) => number | null, min: (r: MRow) => boolean, asc: boolean) =>
      rs.filter((r) => f(r) != null && min(r)).sort((a, b) => (asc ? f(a)! - f(b)! : f(b)! - f(a)!))[0];
    return {
      cpl: pick((r) => r.cpl, (r) => r.adLeads >= 3, true),
      booking: pick((r) => r.costPerBooking, (r) => r.adBookings >= 1, true),
      roas: pick((r) => r.roas, (r) => r.spend > 0 && r.adBookings >= 1, false),
    };
  }, [data]);
  const groupName = GROUPS.find(([k]) => k === g)?.[1] ?? "";
  const dirName = dir === "none" ? "Без напрямку" : directions?.find((d) => d.id === dir)?.name;

  return (
    <>
      <div className="mkt-bar">
        <select className="select" style={{ width: 220 }} value={dir} onChange={(e) => setDir(e.target.value)} aria-label="Напрямок">
          <option value="">Усі напрямки</option>
          {directions?.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          <option value="none">Без напрямку</option>
        </select>
        <div className="mode-tabs" role="tablist">
          {GROUPS.filter(([k]) => !(dir && k === "direction")).map(([k, v]) => (
            <button key={k} role="tab" aria-selected={g === k} className={`chip ${g === k ? "active" : ""}`} onClick={() => setGroup(k)}>{v}</button>
          ))}
        </div>
      </div>

      {error && <div className="card" style={{ color: "var(--error)" }}>{error}</div>}

      <div className="stats-row kpi6">
        <Kpi title="Витрати на рекламу" value={t ? eur(t.spend) : "…"} sub={data && data.rate !== 1 ? `курс кабінету ${data.rate} → EUR` : undefined} />
        <Kpi title="Заявки з реклами" value={t ? String(t.adLeads) : "…"} sub={t ? `нових ${t.newLeads} · повторних ${t.returningLeads}` : undefined} />
        <Kpi title="Вартість заявки" value={t ? money(t.cpl) : "…"} sub={t?.costPerQualified != null ? `кваліфікованої ${eur(t.costPerQualified)}` : undefined} />
        <Kpi title="Звернень" value={t ? String(t.deals) : "…"} sub={t ? `кваліфікованих ${t.qualified} · броней ${t.bookings}` : undefined} />
        <Kpi title="Броні з реклами" value={t ? String(t.adBookings) : "…"} sub={t ? `вартість броні ${money(t.costPerBooking)}` : undefined} />
        <Kpi title="Виручка з реклами" value={t ? eur(t.adRevenue) : "…"} sub={t?.roas != null ? `ROAS ${t.roas.toFixed(1)}×` : t ? "ROAS —" : undefined} />
      </div>

      {t && t.spend === 0 && t.adLeads > 0 && (
        <div className="hint-line">Витрат за цей період ще немає: вони підтягуються з рекламного кабінету у фоні, перший раз це займає до години. Якщо кабінет не в євро - вкажи курс на «Інтеграціях».</div>
      )}

      {data?.timeline && data.timeline.length > 1 && (
        <div className="chart-pair">
          <BarChart title="Витрати по днях" data={data.timeline.map((d) => ({ day: d.day, v: d.spend }))} fmt={(v) => eur(v)} />
          <BarChart title="Заявки з реклами по днях" data={data.timeline.map((d) => ({ day: d.day, v: d.leads }))} fmt={(v) => `${v}`} />
        </div>
      )}

      <div className="card" style={{ marginTop: 16 }}>
        <div style={{ display: "flex", alignItems: "baseline", gap: 12, marginBottom: 6, flexWrap: "wrap" }}>
          <h3 style={{ flex: 1 }}>{groupName}{dirName ? ` · ${dirName}` : ""}</h3>
          {dir && <button className="btn btn-sm btn-ghost" onClick={() => setDir("")}>Усі напрямки</button>}
        </div>
        {(best.cpl || best.booking || best.roas) && (
          <div className="leaders">
            {best.cpl && <span><span className="muted">Найдешевша заявка:</span> <b>{label(best.cpl)}</b> · {eur(best.cpl.cpl!)}</span>}
            {best.booking && <span><span className="muted">Найдешевша бронь:</span> <b>{label(best.booking)}</b> · {eur(best.booking.costPerBooking!)}</span>}
            {best.roas && <span><span className="muted">Найкраща окупність:</span> <b>{label(best.roas)}</b> · ROAS {best.roas.roas!.toFixed(1)}×</span>}
          </div>
        )}
        {!data ? <div className="muted">Завантаження…</div> : rows.length === 0 ? <Empty>За цей період немає ні витрат, ні звернень</Empty> : (
          <div className="table-scroll">
            <table className="table mkt-table">
              <thead>
                <tr>
                  <th>{ONE[g]}</th>
                  {COLS.map((c) => (
                    <th key={c.k} title={c.hint} className="num sortable" aria-sort={sort.k === c.k ? (sort.desc ? "descending" : "ascending") : undefined}
                      onClick={() => setSort((s) => ({ k: c.k, desc: s.k === c.k ? !s.desc : true }))}>
                      {c.t}{sort.k === c.k ? (sort.desc ? " ↓" : " ↑") : ""}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => {
                  const drill = g === "direction";
                  return (
                    <tr key={`${r.key}-${i}`} className={drill ? "clickable" : undefined} onClick={drill ? () => setDir(r.key ?? "none") : undefined}
                      title={drill ? "Відкрити напрямок: аудиторії, кампанії, креативи" : undefined}>
                      <td><div className="mkt-name">
                        {g === "ad" && (r.thumbnail ? <img className="ad-thumb" src={r.thumbnail} alt="" loading="lazy" /> : <span className="ad-thumb" />)}
                        <span className="ellipsis" title={label(r)}>
                          {label(r)}
                          {g === "ad" && r.status && <span className="small muted"> · {r.status === "ACTIVE" || r.status === "active" ? "активне" : "зупинене"}</span>}
                        </span>
                        {g === "ad" && r.permalink && (
                          <a href={r.permalink} target="_blank" rel="noreferrer" className="icon-link" title="Відкрити пост" onClick={(e) => e.stopPropagation()}><Icon name="external" size={14} /></a>
                        )}
                      </div></td>
                      {COLS.map((c) => (
                        <td key={c.k} className="num">
                          {c.fmt ? c.fmt(r) : c.money ? money(r[c.k] as number | null) : String(r[c.k] ?? "—")}
                          {c.k === "adLeads" && r.returningLeads > 0 && <div className="small muted">повт. {r.returningLeads}</div>}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
              {rows.length > 1 && t && (
                <tfoot>
                  <tr>
                    <td><b>Разом</b></td>
                    <td className="num">{eur(t.spend)}</td><td className="num">{t.adLeads}</td><td className="num">{money(t.cpl)}</td>
                    <td className="num">{t.deals}</td><td className="num">{t.qualified}</td><td className="num">{t.bookings}</td>
                    <td className="num">{t.conversion == null ? "—" : `${t.conversion}%`}</td><td className="num">{money(t.costPerBooking)}</td>
                    <td className="num">{eur(t.adRevenue)}</td><td className="num">{t.roas == null ? "—" : `${t.roas.toFixed(1)}×`}</td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        )}
        <div className="small muted" style={{ marginTop: 10 }}>
          Заявка з реклами - людина написала з оголошення або переслала рекламний пост. Повторна - людина вже була в CRM, і її залучили знову (наприклад, ретаргетом). Наведи на заголовок колонки, щоб побачити, як рахується.
        </div>
      </div>
    </>
  );
}

function Kpi({ title, value, sub }: { title: string; value: string; sub?: string }) {
  return (
    <div className="card">
      <div className="small muted">{title}</div>
      <div className="stat">{value}</div>
      {sub && <div className="small muted">{sub}</div>}
    </div>
  );
}

/** Стовпчики по днях: одна серія, одна вісь, підказка при наведенні */
function BarChart({ title, data, fmt }: { title: string; data: { day: string; v: number }[]; fmt: (v: number) => string }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(...data.map((d) => d.v), 0);
  const sum = data.reduce((s, d) => s + d.v, 0);
  const d = (s: string) => new Date(`${s}T12:00:00`).toLocaleDateString("uk-UA", { day: "numeric", month: "short" });
  const h = hover != null ? data[hover] : null;
  return (
    <div className="card chart-card">
      <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
        <h3 style={{ flex: 1 }}>{title}</h3>
        <span className="small muted">{h ? `${d(h.day)}: ` : "разом "}<b style={{ color: "var(--ink)" }}>{fmt(h ? h.v : sum)}</b></span>
      </div>
      {max === 0 ? <div className="muted small" style={{ padding: "32px 0", textAlign: "center" }}>Немає даних за період</div> : (
        <>
          <div className="bars" onMouseLeave={() => setHover(null)}>
            <span className="bars-max small muted">макс. {fmt(max)}</span>
            {data.map((x, i) => (
              <div key={x.day} className={`bar-slot ${hover === i ? "on" : ""}`} onMouseEnter={() => setHover(i)} aria-label={`${d(x.day)}: ${fmt(x.v)}`}>
                <span style={{ height: `${(x.v / max) * 100}%` }} />
              </div>
            ))}
          </div>
          <div className="bars-x small muted"><span>{d(data[0]!.day)}</span><span>{d(data[data.length - 1]!.day)}</span></div>
        </>
      )}
    </div>
  );
}

type Acq = {
  firstSeen: string | null; totalCost: number;
  touches: { id: string; at: string; type: string; adName: string | null; campaign: string | null; audience: string | null; direction: string | null; thumbnail: string | null; cost: number | null; returning: boolean }[];
  bookings: { dealId: string; title: string; advanceAt: string; revenue: number; cac: number; touches: number }[];
};

/** Картка «Залучення» у робочому місці клієнта: кожен дотик з вартістю, повторне залучення, CAC броней (запис 78) */
export function AcquisitionCard({ clientId, onOpenDeal, bare }: { clientId: string; onOpenDeal?: (dealId: string) => void; bare?: boolean }) {
  const { data } = useData<Acq>(`/api/clients/${clientId}/acquisition`);
  const [all, setAll] = useState(false);
  if (!data || data.touches.length === 0) return null;
  const list = all ? data.touches : data.touches.slice(-4);
  const day = (s: string) => new Date(s).toLocaleDateString("uk-UA");
  return (
    <div className={bare ? undefined : "card"}>
      <div style={{ display: "flex", alignItems: "baseline", marginBottom: 6 }}>
        {bare ? <div className="fold-sub" style={{ flex: 1 }}>Залучення</div> : <h3 style={{ flex: 1 }}>Залучення</h3>}
        {data.totalCost > 0 && <span className="small muted">усього {eur(data.totalCost)}</span>}
      </div>
      {data.firstSeen && <div className="small muted" style={{ marginBottom: 6 }}>У CRM з {day(data.firstSeen)}</div>}
      {data.touches.length > list.length && <button className="btn btn-sm btn-ghost" onClick={() => setAll(true)}>Показати всі {data.touches.length}</button>}
      {list.map((x) => (
        <div key={x.id} className="acq-row">
          {x.thumbnail && <img className="ad-thumb" src={x.thumbnail} alt="" loading="lazy" />}
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="ellipsis"><b>{INQUIRY[x.type] ?? x.type}</b>{x.direction ? ` · ${x.direction}` : ""}</div>
            <div className="small muted ellipsis" title={[x.adName, x.campaign].filter(Boolean).join(" · ")}>
              {day(x.at)}{x.returning ? " · повторне залучення" : " · перше залучення"}{x.adName ? ` · ${x.adName}` : ""}
            </div>
          </div>
          <span className="small" style={{ whiteSpace: "nowrap" }}>{x.cost != null ? eur(x.cost) : <span className="muted">—</span>}</span>
        </div>
      ))}
      {data.bookings.map((b) => (
        <div key={b.dealId} className="acq-row acq-booking">
          <div style={{ flex: 1, minWidth: 0 }}>
            <b>Бронь</b>
            {onOpenDeal ? <button className="link-btn ellipsis" title={b.title} onClick={() => onOpenDeal(b.dealId)}>{b.title}</button> : <div className="ellipsis">{b.title}</div>}
            <div className="small muted">аванс {day(b.advanceAt)} · {b.touches} рекламн. дотик{b.touches === 1 ? "" : "и"} · виручка {eur(b.revenue)}</div>
          </div>
          <span className="small" style={{ whiteSpace: "nowrap" }} title="CAC - вартість залучення цієї броні">CAC <b>{eur(b.cac)}</b></span>
        </div>
      ))}
    </div>
  );
}
