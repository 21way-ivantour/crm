"use client";
import { useState, type ReactNode } from "react";
import { Icon } from "./components";
import { INQUIRY, PLATFORM } from "./labels";
import type { Direction, Pipeline, UserLite } from "./types";
import { useRef0 } from "./useData";

/** Те саме, що src/domain/filters.ts (Filter): один набір фільтрів для угод, клієнтів, аналітики, кластерів */
export type Filter = {
  q?: string; pipelineCode?: string; stageIds?: string[]; responsibleUserIds?: string[]; inquiryTypes?: string[];
  directionIds?: string[]; tagCodes?: string[]; status?: ("open" | "won" | "lost")[];
  createdFrom?: string; createdTo?: string; msgFrom?: string; msgTo?: string; msgClientOnly?: boolean;
  utmSource?: string; utmMedium?: string; utmCampaign?: string; campaign?: string; geo?: string;
  platforms?: string[]; unreadOnly?: boolean; stepDue?: boolean; departureId?: string; excludedOnly?: boolean; customersOnly?: boolean;
  activity?: Activity;
};
export type Activity = "today" | "yesterday" | "5d" | "7d" | "14d" | "30d";
/** Швидкі фільтри переписки (запис 105) */
export const ACTIVITY: { v: Activity; label: string }[] = [
  { v: "today", label: "Клієнт писав сьогодні" }, { v: "yesterday", label: "Клієнт писав учора" },
  { v: "5d", label: "Переписка за 5 днів" }, { v: "7d", label: "Переписка за 7 днів" },
  { v: "14d", label: "Переписка за 14 днів" }, { v: "30d", label: "Переписка за місяць" },
];

/** Чия черга (запис 136): на дошці вибираються в тому ж списку, що й час переписки */
export type Preset = "unread" | "waiting" | "step";
const PRESETS: { v: Preset; label: string }[] = [
  { v: "unread", label: "Непрочитані" }, { v: "waiting", label: "Чекають відповіді" }, { v: "step", label: "Крок на сьогодні" },
];

/** Випадний список швидких фільтрів на дошці угод */
export function PresetSelect({ value, onChange }: { value?: Preset | Activity; onChange: (v?: Preset | Activity) => void }) {
  return (
    <select className={`select activity-select ${value ? "on" : ""}`} aria-label="Швидкий фільтр" value={value ?? ""}
      onChange={(e) => onChange((e.target.value || undefined) as Preset | Activity | undefined)}>
      <option value="">Усі угоди</option>
      <optgroup label="Черга">{PRESETS.map((p) => <option key={p.v} value={p.v}>{p.label}</option>)}</optgroup>
      <optgroup label="Коли писали">{ACTIVITY.map((a) => <option key={a.v} value={a.v}>{a.label}</option>)}</optgroup>
    </select>
  );
}

/** Час переписки - у вікні фільтрів */
function ActivitySelect({ value, onChange }: { value?: Activity; onChange: (v?: Activity) => void }) {
  return (
    <select className="select" aria-label="Час переписки" value={value ?? ""} onChange={(e) => onChange((e.target.value || undefined) as Activity | undefined)}>
      <option value="">— без обмеження —</option>
      {ACTIVITY.map((a) => <option key={a.v} value={a.v}>{a.label}</option>)}
    </select>
  );
}
type Tag = { code: string; name: string; group: string | null };
export type FilterField = "pipeline" | "interest" | "customers" | "stages" | "responsible" | "source" | "direction" | "tags" | "status" | "created" | "messages" | "utm" | "platforms" | "unread" | "excluded";

const toLocal = (iso?: string) => (iso ? new Date(iso).toLocaleDateString("sv-SE") : "");
const dayStart = (d: string) => (d ? new Date(`${d}T00:00:00`).toISOString() : undefined);
const dayEnd = (d: string) => (d ? new Date(`${d}T23:59:59.999`).toISOString() : undefined);

export function filterCount(f: Filter): number {
  return Object.entries(f).filter(([k, v]) => k !== "q" && k !== "pipelineCode" && (Array.isArray(v) ? v.length > 0 : v !== undefined && v !== "" && v !== false)).length;
}
export function cleanFilter(f: Filter): Filter {
  return Object.fromEntries(Object.entries(f).filter(([, v]) => (Array.isArray(v) ? v.length > 0 : v !== undefined && v !== "" && v !== false))) as Filter;
}

/** Діапазон дат (календар), значення - мітки часу початку і кінця дня в часовому поясі користувача */
export function DateRange({ from, to, onChange }: { from?: string; to?: string; onChange: (from?: string, to?: string) => void }) {
  return (
    <div className="range">
      <input className="input" type="date" value={toLocal(from)} onChange={(e) => onChange(dayStart(e.target.value), to)} aria-label="Від" />
      <span className="muted">-</span>
      <input className="input" type="date" value={toLocal(to)} onChange={(e) => onChange(from, dayEnd(e.target.value))} aria-label="До" />
    </div>
  );
}

/** Готові періоди (запис 112): тиждень і місяць - поточні й минулі, 30 днів; тиждень з понеділка */
export function periodPresets(now = new Date()) {
  const d0 = (d: Date) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
  const d1 = (d: Date) => { const x = new Date(d); x.setHours(23, 59, 59, 999); return x; };
  const today = d0(now);
  const mon = new Date(today); mon.setDate(today.getDate() - ((today.getDay() + 6) % 7));
  const prevMon = new Date(mon); prevMon.setDate(mon.getDate() - 7);
  const prevSun = new Date(mon); prevSun.setDate(mon.getDate() - 1);
  const m1 = new Date(today.getFullYear(), today.getMonth(), 1);
  const pm1 = new Date(today.getFullYear(), today.getMonth() - 1, 1);
  const pmEnd = new Date(today.getFullYear(), today.getMonth(), 0);
  const d30 = new Date(today); d30.setDate(today.getDate() - 29);
  const r = (a: Date, b: Date) => ({ from: d0(a).toISOString(), to: d1(b).toISOString() });
  return [
    { k: "week", label: "Цей тиждень", ...r(mon, today) },
    { k: "prevWeek", label: "Минулий тиждень", ...r(prevMon, prevSun) },
    { k: "month", label: "Цей місяць", ...r(m1, today) },
    { k: "prevMonth", label: "Минулий місяць", ...r(pm1, pmEnd) },
    { k: "30d", label: "30 днів", ...r(d30, today) },
  ];
}

/** Період: швидкі кнопки + календар «від - до» */
export function PeriodPicker({ from, to, onChange }: { from: string; to: string; onChange: (from?: string, to?: string) => void }) {
  const presets = periodPresets();
  const same = (a: string, b: string) => toLocal(a) === toLocal(b);
  return (
    <div className="period-picker">
      <div className="seg" role="group" aria-label="Період">
        {presets.map((p) => (
          <button key={p.k} type="button" className={same(p.from, from) && same(p.to, to) ? "on" : ""} onClick={() => onChange(p.from, p.to)}>{p.label}</button>
        ))}
      </div>
      <DateRange from={from} to={to} onChange={onChange} />
    </div>
  );
}

function Multi({ options, value, onChange }: { options: { v: string; label: string }[]; value?: string[]; onChange: (v: string[]) => void }) {
  const set = new Set(value ?? []);
  return (
    <div className="multi">
      {options.map((o) => (
        <button type="button" key={o.v} className={`chip ${set.has(o.v) ? "active" : ""}`}
          onClick={() => { if (set.has(o.v)) set.delete(o.v); else set.add(o.v); onChange([...set]); }}>{o.label}</button>
      ))}
    </div>
  );
}

/**
 * Пошук і фільтри в одному вікні по центру екрана (записи 45, 47): кнопка виглядає як поле пошуку,
 * у вікні - рядок пошуку, швидкі перемикачі і всі поля фільтра. Застосовується одразу, «Готово» закриває.
 */
export function FilterButton({ value, onChange, fields, pipelineCode, search, quick, footerExtra }: {
  value: Filter; onChange: (f: Filter) => void; fields: FilterField[]; pipelineCode?: string;
  search?: { value: string; onChange: (v: string) => void; placeholder: string };
  quick?: ReactNode; footerExtra?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const n = filterCount(value) + (quickCount(quick));
  const label = search?.value ? search.value : search ? search.placeholder : "Фільтри";
  return (
    <>
      <button className={`search-trigger ${n || search?.value ? "active" : ""}`} onClick={() => setOpen(true)} aria-haspopup="dialog">
        <Icon name={search ? "search" : "filter"} size={16} />
        <span className={`ellipsis ${search?.value ? "" : "muted"}`}>{label}</span>
        {n > 0 && <span className="fcount">{n}</span>}
      </button>
      {open && (
        <div className="scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal search-modal" role="dialog" aria-label="Пошук і фільтри">
            <div className="modal-head"><h2>{search ? "Пошук і фільтри" : "Фільтри"}</h2><button className="icon-btn" onClick={() => setOpen(false)} aria-label="Закрити"><Icon name="x" size={18} /></button></div>
            {search && (
              <div className="search" style={{ marginBottom: 16 }}>
                <Icon name="search" size={16} />
                <input autoFocus placeholder={search.placeholder} value={search.value} onChange={(e) => search.onChange(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") setOpen(false); }} />
                {search.value && <button className="icon-btn xs" onClick={() => search.onChange("")} aria-label="Очистити"><Icon name="x" size={14} /></button>}
              </div>
            )}
            {quick && <div className="field" style={{ marginBottom: 16 }}><label className="label">Швидко</label><div className="multi">{quick}</div></div>}
            <FilterBody value={value} onChange={onChange} fields={fields} pipelineCode={pipelineCode} onClose={() => setOpen(false)} footerExtra={footerExtra} />
          </div>
        </div>
      )}
    </>
  );
}

/** Скільки швидких перемикачів увімкнено (кнопки з класом active) */
function quickCount(q: ReactNode): number {
  let n = 0;
  const walk = (x: ReactNode) => {
    if (Array.isArray(x)) return x.forEach(walk);
    if (x && typeof x === "object" && "props" in x) {
      const props = (x as { props: { className?: string; children?: ReactNode } }).props;
      if (typeof props.className === "string" && /\bactive\b/.test(props.className)) n++;
      else walk(props.children);
    }
  };
  walk(q);
  return n;
}

export function FilterBody({ value: f, onChange, fields, pipelineCode, onClose, footerExtra }: { value: Filter; onChange: (f: Filter) => void; fields: FilterField[]; pipelineCode?: string; onClose?: () => void; footerExtra?: ReactNode }) {
  const users = useRef0<UserLite[]>("/api/users");
  const directions = useRef0<Direction[]>("/api/directions");
  const tags = useRef0<Tag[]>("/api/tags");
  const pipelines = useRef0<Pipeline[]>("/api/pipelines");
  const pipe = pipelines?.find((p) => p.code === (pipelineCode ?? f.pipelineCode));
  const has = (x: FilterField) => fields.includes(x);
  const set = (patch: Partial<Filter>) => onChange(cleanFilter({ ...f, ...patch }));
  return (
    <>
      <div className="filter-grid">
        {has("responsible") && <div className="field"><label className="label">Менеджер</label>
          <Multi options={(users ?? []).map((u) => ({ v: u.id, label: u.fullName }))} value={f.responsibleUserIds} onChange={(v) => set({ responsibleUserIds: v })} /></div>}
        {has("pipeline") && <div className="field"><label className="label">Воронка</label>
          <select className="select" value={f.pipelineCode ?? ""} onChange={(e) => set({ pipelineCode: e.target.value || undefined, stageIds: undefined })}>
            <option value="">Усі воронки</option>
            {(pipelines ?? []).map((p) => <option key={p.code} value={p.code}>{p.name}</option>)}
          </select></div>}
        {has("interest") && <InterestSelect value={f.departureId} onChange={(v) => set({ departureId: v })} />}
        {has("stages") && pipe && <div className="field"><label className="label">Етап</label>
          <Multi options={pipe.stages.map((s) => ({ v: s.id, label: s.name }))} value={f.stageIds} onChange={(v) => set({ stageIds: v })} /></div>}
        {has("source") && <div className="field"><label className="label">Джерело</label>
          <Multi options={Object.entries(INQUIRY).map(([v, label]) => ({ v, label }))} value={f.inquiryTypes} onChange={(v) => set({ inquiryTypes: v })} /></div>}
        {has("direction") && <div className="field"><label className="label">Напрямок</label>
          <Multi options={[...(directions ?? []).map((d) => ({ v: d.id, label: d.name })), { v: "none", label: "Не визначено" }]} value={f.directionIds} onChange={(v) => set({ directionIds: v })} /></div>}
        {has("tags") && <div className="field"><label className="label">Мітки</label>
          <Multi options={(tags ?? []).map((t) => ({ v: t.code, label: t.name }))} value={f.tagCodes} onChange={(v) => set({ tagCodes: v })} /></div>}
        {has("platforms") && <div className="field"><label className="label">Канал</label>
          <Multi options={["instagram", "messenger", "whatsapp", "telegram", "site", "email"].map((p) => ({ v: p, label: PLATFORM[p]!.name }))} value={f.platforms} onChange={(v) => set({ platforms: v })} /></div>}
        {has("status") && <div className="field"><label className="label">Стан угоди</label>
          <Multi options={[{ v: "open", label: "Відкрита" }, { v: "won", label: "Успішна" }, { v: "lost", label: "Відмова" }]} value={f.status} onChange={(v) => set({ status: v as Filter["status"] })} /></div>}
        {has("created") && <div className="field"><label className="label">Дата створення угоди</label>
          <DateRange from={f.createdFrom} to={f.createdTo} onChange={(a, b) => set({ createdFrom: a, createdTo: b })} /></div>}
        {has("messages") && <div className="field"><label className="label">Коли була переписка</label>
          <ActivitySelect value={f.activity} onChange={(v) => set({ activity: v })} /></div>}
        {has("messages") && <div className="field"><label className="label">Дата переписки</label>
          <DateRange from={f.msgFrom} to={f.msgTo} onChange={(a, b) => set({ msgFrom: a, msgTo: b })} />
          <label className="check-line" style={{ marginTop: 8 }}>
            <input type="checkbox" checked={!!f.msgClientOnly} onChange={(e) => set({ msgClientOnly: e.target.checked })} /> лише повідомлення від клієнта
          </label></div>}
        {has("utm") && <div className="field" style={{ columnSpan: "all" }}><label className="label">Реклама і UTM-мітки</label>
          <div className="grid-2" style={{ gap: 8, gridTemplateColumns: "repeat(5, 1fr)" }}>
            <input className="input" placeholder="utm_source" value={f.utmSource ?? ""} onChange={(e) => set({ utmSource: e.target.value })} />
            <input className="input" placeholder="utm_medium" value={f.utmMedium ?? ""} onChange={(e) => set({ utmMedium: e.target.value })} />
            <input className="input" placeholder="utm_campaign" value={f.utmCampaign ?? ""} onChange={(e) => set({ utmCampaign: e.target.value })} />
            <input className="input" placeholder="Кампанія" value={f.campaign ?? ""} onChange={(e) => set({ campaign: e.target.value })} />
            <input className="input" placeholder="Гео (UA, PL…)" value={f.geo ?? ""} onChange={(e) => set({ geo: e.target.value })} />
          </div></div>}
        {has("unread") && <label className="check-line">
          <input type="checkbox" checked={!!f.unreadOnly} onChange={(e) => set({ unreadOnly: e.target.checked })} /> лише з непрочитаними</label>}
        {has("excluded") && <label className="check-line">
          <input type="checkbox" checked={!!f.excludedOnly} onChange={(e) => set({ excludedOnly: e.target.checked })} /> показати контакти «Поза воронкою»</label>}
        {has("customers") && <label className="check-line">
          <input type="checkbox" checked={!!f.customersOnly} onChange={(e) => set({ customersOnly: e.target.checked })} /> лише клієнти з авансом</label>}
      </div>
      <div className="modal-foot" style={{ marginTop: 16 }}>
        {footerExtra}
        <span className="spacer" />
        <button className="btn btn-ghost" onClick={() => onChange(cleanFilter({ q: f.q, pipelineCode: f.pipelineCode }))}>Скинути</button>
        {onClose && <button className="btn btn-primary" onClick={onClose}>Готово</button>}
      </div>
    </>
  );
}

type DepLite = { departure: { id: string; title: string; startDate: string | null; endDate: string | null } };
/** Цікавить заїзд (запис 114): угоди з обраною датою виїзду, майбутні виїзди */
function InterestSelect({ value, onChange }: { value?: string; onChange: (v?: string) => void }) {
  const deps = useRef0<DepLite[]>("/api/departures");
  const today = new Date().toISOString().slice(0, 10);
  const list = (deps ?? []).filter((d) => d.departure.id === value || !d.departure.endDate || d.departure.endDate >= today);
  return (
    <div className="field"><label className="label">Цікавить заїзд</label>
      <select className="select" value={value ?? ""} onChange={(e) => onChange(e.target.value || undefined)}>
        <option value="">— будь-який —</option>
        {list.map((d) => <option key={d.departure.id} value={d.departure.id}>{d.departure.title}</option>)}
      </select></div>
  );
}

/** Фільтр у рядок запиту */
export const fq = (f: Filter) => encodeURIComponent(JSON.stringify(cleanFilter(f)));
