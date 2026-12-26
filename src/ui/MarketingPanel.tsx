"use client";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { AdPeople } from "./AdPeople";
import { Empty, Icon } from "./components";
import { adMoney, dec, eur, num, percent } from "./format";
import { INQUIRY } from "./labels";
import type { Direction } from "./types";
import { useData, useRef0, useStored } from "./useData";

type MRow = {
  key: string | null; label: string; thumbnail?: string | null; permalink?: string | null; status?: string | null;
  spend: number; impressions: number; clicks: number; reach: number; conversations: number;
  frequency: number | null; ctr: number | null; costPerConversation: number | null;
  adLeads: number; newLeads: number; returningLeads: number;
  deals: number; qualified: number; bookings: number; adBookings: number; revenue: number; adRevenue: number;
  cpl: number | null; costPerQualified: number | null; costPerBooking: number | null; roas: number | null; conversion: number | null;
};
type MTotal = Omit<MRow, "key" | "label" | "thumbnail" | "permalink" | "status">;
type Organic = { deals: number; qualified: number; bookings: number; subscription: number; threads: number; revenue: number; conversion: number | null };
type Report = { group?: string; rate: number; currency: string; rows: MRow[]; total: MTotal; organic: Organic; timeline: { day: string; spend: number; leads: number }[] | null };
type Reach = Record<string, { reach: number; frequency: number; exact: boolean }>;

const ONE: Record<string, string> = { direction: "Напрямок", audience: "Аудиторія", source: "Джерело", campaign: "Кампанія", adset: "Група оголошень", ad: "Креатив" };
const GROUPS: [string, string][] = [
  ["direction", "Напрямки"], ["audience", "Тип аудиторії"], ["source", "Джерело звернення"],
  ["campaign", "Кампанії"], ["adset", "Групи оголошень"], ["ad", "Креативи"],
];
const AUD: Record<string, string> = { cold: "Холодна", retarget: "Ретаргет", lookalike: "Схожа", other: "Інша / не визначено" };

type Col = { k: keyof MRow; t: string; hint: string; kind?: "ad" | "eur"; fmt?: (r: MRow, cur: string) => string; part: "cab" | "crm" };
/** Колонки як у рекламному кабінеті (у $), далі - що з цього вийшло в CRM (запис 111) */
const COLS: Col[] = [
  { part: "cab", k: "spend", t: "Витрати", hint: "Витрати рекламного кабінету за період, у валюті кабінету", kind: "ad" },
  { part: "cab", k: "impressions", t: "Покази", hint: "Покази оголошень за період" },
  { part: "cab", k: "reach", t: "Охоплення", hint: "Унікальні люди за період. Для кампанії, групи й креативу - точне з кабінету; для напрямку й аудиторії - сума денних охоплень (≈)" },
  { part: "cab", k: "frequency", t: "Частота", hint: "Покази / охоплення: скільки разів у середньому людина бачила рекламу", fmt: (r) => (r.frequency == null ? "—" : dec(r.frequency, 2)) },
  { part: "cab", k: "clicks", t: "Кліки (усі)", hint: "Усі кліки по оголошенню" },
  { part: "cab", k: "ctr", t: "CTR (усі)", hint: "Кліки (усі) / покази", fmt: (r) => (r.ctr == null ? "—" : `${dec(r.ctr, 2)}%`) },
  { part: "cab", k: "conversations", t: "Переписки", hint: "Розпочаті переписки за даними кабінету" },
  { part: "cab", k: "costPerConversation", t: "Ціна переписки", hint: "Витрати / розпочаті переписки", kind: "ad" },
  { part: "crm", k: "adLeads", t: "Заявки", hint: "Людина написала з оголошення в CRM. Нові - вперше в CRM; повторні - вже були в базі" },
  { part: "crm", k: "cpl", t: "Ціна заявки", hint: "Витрати / заявки з реклами в CRM", kind: "ad" },
  { part: "crm", k: "qualified", t: "Кваліф.", hint: "Угоди, що дійшли до кваліфікації або далі" },
  { part: "crm", k: "costPerQualified", t: "Ціна кваліф.", hint: "Витрати / кваліфіковані з реклами", kind: "ad" },
  { part: "crm", k: "deals", t: "Звернень", hint: "Нові угоди за період з будь-якого джерела" },
  { part: "crm", k: "bookings", t: "Броні", hint: "Угоди періоду з отриманим авансом" },
  { part: "crm", k: "conversion", t: "Конв.", hint: "Броні / звернення", fmt: (r) => percent(r.conversion) },
  { part: "crm", k: "costPerBooking", t: "Ціна клієнта", hint: "CAC: витрати / броні, що прийшли з реклами", kind: "ad" },
  { part: "crm", k: "adRevenue", t: "Виручка", hint: "Сума броней угод, що прийшли з реклами, EUR", kind: "eur" },
  { part: "crm", k: "roas", t: "ROAS", hint: "Виручка з реклами / витрати (витрати переводяться в EUR за курсом з «Інтеграцій»)", fmt: (r) => (r.roas == null ? "—" : `${dec(r.roas, 1)}×`) },
];

/** Маркетинг і юніт-економіка (записи 77-79, 111): реклама в $, як у кабінеті; виручка в EUR */
export function MarketingPanel({ from, to }: { from: string; to: string }) {
  const directions = useRef0<Direction[]>("/api/directions");
  const [dir, setDir] = useStored("mkt.dir", "");
  const [group, setGroup] = useStored("mkt.group", "direction");
  // Відкритий рядок: люди, які прийшли з цієї кампанії, групи чи креативу (запис 151)
  const [who, setWho] = useState<{ g: string; key: string | null; label: string } | null>(null);
  // «Назад» повертає до того самого рядка таблиці, а не на початок сторінки
  const root = useRef<HTMLDivElement>(null);
  const place = useRef(0);
  const screen = () => root.current?.closest(".page") ?? null;
  const openRow = (r: MRow) => { place.current = screen()?.scrollTop ?? 0; setWho({ g: sg, key: r.key, label: label(r) }); };
  useLayoutEffect(() => {
    const el = who ? null : screen();
    if (el && place.current) { el.scrollTop = place.current; place.current = 0; }
  }, [who]);
  const [sort, setSort] = useState<{ k: keyof MRow; desc: boolean }>({ k: "spend", desc: true });
  const g = dir && group === "direction" ? "audience" : group;
  const range = `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
  const url = `/api/analytics/marketing?group=${g}&timeline=1&${range}${dir ? `&direction=${dir}` : ""}`;
  // Розріз перемикається без стрибка сторінки: до нових цифр видно попередні, приглушені
  const { data, error, stale } = useData<Report>(url, undefined, { keep: true });
  const sg = data?.group ?? g;
  const cur = data?.currency ?? "USD";
  const ad = (v: number | null | undefined) => adMoney(v, cur);
  // Точне охоплення - окремим запитом, коли звіт уже на екрані
  const exactGroup = sg === "campaign" || sg === "adset" || sg === "ad";
  const reachKeys = exactGroup ? (data?.rows ?? []).filter((r) => r.key && r.spend > 0).slice(0, 40).map((r) => r.key!).join("|") : "";
  const reachUrl = data && !stale && data.total.spend > 0 ? `/api/analytics/marketing/reach?group=${sg}&${range}&keys=${encodeURIComponent(reachKeys)}` : null;
  const reach = useData<{ reach: Reach }>(reachUrl).data?.reach;

  const merged = useMemo(() => (data?.rows ?? []).map((r) => {
    const x = r.key ? reach?.[r.key] : undefined;
    return x ? { ...r, reach: x.reach, frequency: x.frequency, exactReach: true } : { ...r, exactReach: false };
  }), [data, reach]);
  const t = data?.total;
  const tReach = reach?.__total;
  const total = t ? (tReach && !dir ? { ...t, reach: tReach.reach, frequency: tReach.frequency } : t) : null;

  const label = (r: MRow) => (r.key == null ? "Не визначено" : sg === "audience" ? AUD[r.key] ?? r.key : sg === "source" ? INQUIRY[r.key] ?? r.key : r.label);
  const rows = useMemo(() => {
    const list = [...merged];
    list.sort((a, b) => {
      const x = a[sort.k], y = b[sort.k];
      const nx = typeof x === "number" ? x : x == null ? -Infinity : 0, ny = typeof y === "number" ? y : y == null ? -Infinity : 0;
      return sort.desc ? ny - nx : nx - ny;
    });
    return list;
  }, [merged, sort]);
  // Лідери: найдешевша переписка, найдешевша бронь, найкраща окупність
  const best = useMemo(() => {
    const rs = data?.rows ?? [];
    const pick = (f: (r: MRow) => number | null, min: (r: MRow) => boolean, asc: boolean) =>
      rs.filter((r) => f(r) != null && min(r)).sort((a, b) => (asc ? f(a)! - f(b)! : f(b)! - f(a)!))[0];
    return {
      conv: pick((r) => r.costPerConversation, (r) => r.conversations >= 3, true),
      booking: pick((r) => r.costPerBooking, (r) => r.adBookings >= 1, true),
      roas: pick((r) => r.roas, (r) => r.spend > 0 && r.adBookings >= 1, false),
    };
  }, [data]);
  const dirName = dir === "none" ? "Без напрямку" : directions?.find((d) => d.id === dir)?.name;
  const cell = (c: Col, r: MRow & { exactReach?: boolean }) => {
    if (c.fmt) return c.fmt(r, cur);
    const v = r[c.k] as number | null;
    if (c.kind === "ad") return ad(v);
    if (c.kind === "eur") return eur(v);
    if (c.k === "reach") return v ? `${r.exactReach || exactGroup ? "" : "≈"}${num(v)}` : "—";
    return typeof v === "number" ? num(v) : "—";
  };
  const o = data?.organic;

  if (who) {
    const r = who.g === sg ? merged.find((x) => x.key === who.key) : undefined;
    const facts: [string, string][] = r ? COLS.filter((c) => ["spend", "conversations", "adLeads", "cpl", "costPerQualified", "bookings", "costPerBooking", "adRevenue"].includes(c.k)).map((c) => [c.t, cell(c, r)]) : [];
    return <AdPeople group={ONE[who.g] ?? ""} title={who.label} permalink={r?.permalink} facts={facts} onBack={() => setWho(null)}
      thumb={who.g === "ad" && who.key ? <AdThumb adId={who.key} /> : undefined}
      url={`/api/analytics/marketing/people?group=${who.g}&${range}${who.key === null ? "" : `&key=${encodeURIComponent(who.key)}`}${dir ? `&direction=${dir}` : ""}`} />;
  }
  return (
    <div ref={root} className={stale ? "is-stale" : undefined} aria-busy={stale}>
      <div className="panel-bar">
        <select className="select" value={dir} onChange={(e) => setDir(e.target.value)} aria-label="Напрямок">
          <option value="">Усі напрямки</option>
          {directions?.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          <option value="none">Без напрямку</option>
        </select>
      </div>

      {error && <div className="card" style={{ color: "var(--error)" }}>{error}</div>}

      <div className="stats-row kpi6">
        <Kpi title="Витрати на рекламу" value={total ? ad(total.spend) : "…"} sub={total ? `покази ${num(total.impressions)} · кліки ${num(total.clicks)}` : undefined} />
        <Kpi title="Охоплення" value={total ? (total.reach ? `${tReach && !dir ? "" : "≈"}${num(total.reach)}` : "—") : "…"}
          sub={total?.frequency != null ? `частота ${dec(total.frequency, 2)} · CTR ${total.ctr == null ? "—" : `${dec(total.ctr, 2)}%`}` : undefined} />
        <Kpi title="Переписки з реклами" value={total ? num(total.conversations) : "…"} sub={total ? `ціна переписки ${ad(total.costPerConversation)}` : undefined} />
        <Kpi title="Заявки в CRM" value={total ? num(total.adLeads) : "…"} sub={total ? `ціна ${ad(total.cpl)} · кваліф. ${ad(total.costPerQualified)}` : undefined} />
        <Kpi title="Клієнти з реклами" value={total ? num(total.adBookings) : "…"} sub={total ? `ціна клієнта ${ad(total.costPerBooking)}` : undefined} />
        <Kpi title="Виручка з реклами" value={total ? eur(total.adRevenue) : "…"} sub={total?.roas != null ? `ROAS ${dec(total.roas, 1)}×` : total ? "ROAS —" : undefined} />
      </div>

      {o && (
        <div className="card organic-card">
          <div className="card-head"><h3>Органіка</h3></div>
          <div className="organic-grid">
            <div><div className="small muted">Звернень</div><div className="stat-sm">{num(o.deals)}</div><div className="small muted">з них підписки {num(o.subscription)}{o.threads ? `, Threads ${num(o.threads)}` : ""}</div></div>
            <div><div className="small muted">Кваліфікованих</div><div className="stat-sm">{num(o.qualified)}</div></div>
            <div><div className="small muted">Броней</div><div className="stat-sm">{num(o.bookings)}</div><div className="small muted">конверсія {percent(o.conversion)}</div></div>
            <div><div className="small muted">Виручка</div><div className="stat-sm">{eur(o.revenue)}</div></div>
          </div>
        </div>
      )}

      {data?.timeline && data.timeline.length > 1 && (
        <div className="chart-pair">
          <BarChart title="Витрати по днях" data={data.timeline.map((d) => ({ day: d.day, v: d.spend }))} fmt={(v) => ad(v)} />
          <BarChart title="Заявки з реклами по днях" data={data.timeline.map((d) => ({ day: d.day, v: d.leads }))} fmt={num} />
        </div>
      )}

      <div className="card" style={{ marginTop: 16 }}>
        {/* Розріз таблиці - у самій таблиці: на показники вище він не впливає */}
        <div className="card-head">
          <h3>{dirName ?? "Результат реклами"}</h3>
          {dir && <button className="btn btn-sm btn-ghost" onClick={() => setDir("")}>Усі напрямки</button>}
          <div className="chips" role="tablist" aria-label="Розріз таблиці">
            {GROUPS.filter(([k]) => !(dir && k === "direction")).map(([k, v]) => (
              <button key={k} role="tab" aria-selected={g === k} className={`chip ${g === k ? "active" : ""}`} onClick={() => setGroup(k)}>{v}</button>
            ))}
          </div>
        </div>
        {(best.conv || best.booking || best.roas) && (
          <div className="leaders">
            {best.conv && <span><span className="muted">Найдешевша переписка:</span> <b>{label(best.conv)}</b> · {ad(best.conv.costPerConversation)}</span>}
            {best.booking && <span><span className="muted">Найдешевший клієнт:</span> <b>{label(best.booking)}</b> · {ad(best.booking.costPerBooking)}</span>}
            {best.roas && <span><span className="muted">Найкраща окупність:</span> <b>{label(best.roas)}</b> · ROAS {dec(best.roas.roas!, 1)}×</span>}
          </div>
        )}
        {!data ? <div className="muted">Завантаження…</div> : rows.length === 0 ? <Empty>За цей період немає ні витрат, ні звернень</Empty> : (
          <div className="table-scroll">
            <table className="table mkt-table">
              <thead>
                <tr className="mkt-parts">
                  <th />
                  <th colSpan={COLS.filter((c) => c.part === "cab").length}>Рекламний кабінет, {cur === "USD" ? "$" : cur}</th>
                  <th colSpan={COLS.filter((c) => c.part === "crm").length} className="part-start">Результат у CRM, виручка в €</th>
                </tr>
                <tr>
                  <th>{ONE[sg]}</th>
                  {COLS.map((c, i) => (
                    <th key={c.k} title={c.hint} className={`num sortable ${i > 0 && COLS[i - 1]!.part !== c.part ? "part-start" : ""}`} aria-sort={sort.k === c.k ? (sort.desc ? "descending" : "ascending") : undefined}
                      onClick={() => setSort((s) => ({ k: c.k, desc: s.k === c.k ? !s.desc : true }))}>
                      {c.t}{sort.k === c.k ? (sort.desc ? " ↓" : " ↑") : ""}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => {
                  const drill = sg === "direction";
                  return (
                    <tr key={`${r.key}-${i}`} className="clickable" onClick={() => (drill ? setDir(r.key ?? "none") : openRow(r))}>
                      <td><div className="mkt-name">
                        {sg === "ad" && (r.key ? <AdThumb adId={r.key} /> : <span className="ad-thumb" />)}
                        <span className="ellipsis" title={label(r)}>
                          <button className="row-open" onClick={(e) => { e.stopPropagation(); if (drill) setDir(r.key ?? "none"); else openRow(r); }}>{label(r)}</button>
                          {sg === "ad" && r.status && <span className="small muted"> · {r.status === "ACTIVE" || r.status === "active" ? "активне" : "зупинене"}</span>}
                        </span>
                        {sg === "ad" && r.permalink && (
                          <a href={r.permalink} target="_blank" rel="noreferrer" className="icon-link" title="Відкрити пост" onClick={(e) => e.stopPropagation()}><Icon name="external" size={14} /></a>
                        )}
                      </div></td>
                      {COLS.map((c, j) => (
                        <td key={c.k} className={`num ${j > 0 && COLS[j - 1]!.part !== c.part ? "part-start" : ""}`}>
                          {cell(c, r)}
                          {c.k === "adLeads" && r.returningLeads > 0 && <div className="small muted">повт. {r.returningLeads}</div>}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
              {rows.length > 1 && total && (
                <tfoot>
                  <tr>
                    <td><b>Разом</b></td>
                    {COLS.map((c, j) => (
                      <td key={c.k} className={`num ${j > 0 && COLS[j - 1]!.part !== c.part ? "part-start" : ""}`}>
                        {cell(c, { ...(total as MTotal), key: "__total", label: "", exactReach: !!tReach && !dir } as MRow & { exactReach: boolean })}
                      </td>
                    ))}
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

/** Мініатюра креативу - маленька копія з CRM (посилання кабінету на картинки протухають) */
function AdThumb({ adId }: { adId: string }) {
  const [failed, setFailed] = useState(false);
  return failed ? <span className="ad-thumb" /> : <img className="ad-thumb" src={`/api/previews/${encodeURIComponent(`ad:${adId}`)}`} alt="" loading="lazy" onError={() => setFailed(true)} />;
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
    <div className="card">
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
        {data.totalCost > 0 && <span className="small muted">реклама {adMoney(data.totalCost)}</span>}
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
          <span className="small" style={{ whiteSpace: "nowrap" }}>{x.cost != null ? adMoney(x.cost) : <span className="muted">—</span>}</span>
        </div>
      ))}
      {data.bookings.map((b) => (
        <div key={b.dealId} className="acq-row acq-booking">
          <div style={{ flex: 1, minWidth: 0 }}>
            <b>Бронь</b>
            {onOpenDeal ? <button className="link-btn ellipsis" title={b.title} onClick={() => onOpenDeal(b.dealId)}>{b.title}</button> : <div className="ellipsis">{b.title}</div>}
            <div className="small muted">аванс {day(b.advanceAt)} · {b.touches} рекламн. дотик{b.touches === 1 ? "" : "и"} · виручка {eur(b.revenue)}</div>
          </div>
          <span className="small" style={{ whiteSpace: "nowrap" }} title="CAC - вартість реклами, що привела до цієї броні">CAC <b>{adMoney(b.cac)}</b></span>
        </div>
      ))}
    </div>
  );
}
