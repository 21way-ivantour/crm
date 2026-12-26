"use client";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { api, ApiError } from "./api";
import { askConfirm, askText, Avatar, Empty, Icon, Modal, toast } from "./components";
import { dateTime, daysWord, eur } from "./format";
import { canDo, useMe, useTabs } from "./Shell";
import { cleanFilter, FilterButton, filterCount, fq, type Filter, type FilterField } from "./FilterPanel";
import type { Client, Duplicate, UserLite } from "./types";
import { useData, useRef0 } from "./useData";

type Row = Client & {
  trips?: number; spent?: number | null;
  last?: { id: string; title: string; start: string | null; upcoming: boolean } | null;
  interest?: { title: string; start: string | null } | null;
};
const daysTo = (v: string) => Math.round((+new Date(`${v}T12:00:00`) - new Date().setHours(12, 0, 0, 0)) / 86400_000);
const Trip = ({ title, note }: { title: string; note: string | null }) => <div className="trip-cell"><span className="ellipsis" title={title}>{title}</span>{note && <span className="small muted">{note}</span>}</div>;

/** Список клієнтів з пошуком (імʼя, телефон, email, @нік) і підказки дублів */
export function ClientsList() {
  const me = useMe();
  const router = useRouter();
  const tabs = useTabs();
  const [filter, setFilter] = useState<Filter>({});
  const [saving, setSaving] = useState(false);
  const users = useRef0<UserLite[]>("/api/users");
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  const [adding, setAdding] = useState(false);
  // Усі контакти (у т.ч. з архівів і старої переписки без угод) або лише ті, хто вніс аванс; пошук завжди по всіх
  const [all, setAll] = useState(false);
  useEffect(() => { const t = setTimeout(() => setTerm(q), 300); return () => clearTimeout(t); }, [q]);
  const hasF = filterCount(filter) > 0;
  // Лише ті, хто вніс аванс (запис 33); усі звернення - на дошці «Угоди»
  const { data } = useData<Row[]>(`/api/clients?limit=${hasF || all ? 500 : 200}&f=${fq({ ...filter, q: term.trim() || undefined, ...(all || term.trim() ? { customersOnly: false } : {}) })}`);
  const canMerge = canDo(me, "clients", "edit");
  const { data: dups, reload: reloadDups } = useData<Duplicate[]>(canMerge ? "/api/duplicates?limit=2000" : null);
  const twins = useMemo(() => (dups ?? []).filter((d) => !d.noChat), [dups]);
  const noChat = useMemo(() => (dups ?? []).filter((d) => d.noChat).sort((a, b) => a.nameA.localeCompare(b.nameA, "uk")), [dups]);
  const userName = (id: string | null) => users?.find((u) => u.id === id)?.fullName ?? "—";

  return (
    <div className="page">
      <div className="page-head">
        <h1>Клієнти</h1>
        <div className="seg" role="group" aria-label="Кого показати">
          <button className={!all ? "on" : ""} aria-pressed={!all} onClick={() => setAll(false)}>Внесли аванс</button>
          <button className={all ? "on" : ""} aria-pressed={all} onClick={() => setAll(true)}>Усі контакти</button>
        </div>
        <div className="spacer" />
        <FilterButton value={filter} onChange={setFilter} fields={CLIENT_FIELDS} search={{ value: q, onChange: setQ, placeholder: "Пошук по всіх контактах: імʼя, телефон, @нік" }} />
        {hasF && canDo(me, "clients", "edit") && <button className="btn" onClick={() => setSaving(true)}>Зберегти як кластер</button>}
        {canDo(me, "clients", "create") && <button className="btn btn-primary" onClick={() => setAdding(true)}><Icon name="plus" size={18} /> Новий клієнт</button>}
      </div>

      {canMerge && twins.length > 0 && <DuplicatesCard dups={twins} onDone={reloadDups} />}
      {canMerge && noChat.length > 0 && <NoChatCard dups={noChat} onDone={reloadDups} />}

      {!data ? <div className="muted">Завантаження…</div> : data.length === 0 ? <Empty>Нікого не знайдено</Empty> : (
        <table className="table">
          <thead><tr><th>Клієнт</th><th>Телефон</th><th className="num">Поїздок</th>{me.permissions.sensitive.payments && <th className="num">Сума</th>}<th>Останній тур</th><th>Цікавить зараз</th><th>Відповідальний</th><th>Остання активність</th></tr></thead>
          <tbody>
            {data.map((c) => (
              <tr key={c.id} className="clickable" onClick={() => tabs.open(c.id, c.displayName)}>
                <td><span style={{ display: "flex", gap: 10, alignItems: "center" }}><Avatar name={c.displayName} src={c.avatarUrl} size="sm" /><b>{c.displayName}</b>{c.excludedAt && <span className="pill">Поза воронкою</span>}</span></td>
                <td>{c.primaryPhone ?? <span className="muted">—</span>}</td>
                <td className="num">{c.trips || <span className="muted">—</span>}</td>
                {me.permissions.sensitive.payments && <td className="num">{c.spent ? eur(c.spent) : <span className="muted">—</span>}</td>}
                <td>{c.last ? <Trip title={c.last.title} note={c.last.upcoming && c.last.start ? (daysTo(c.last.start) > 0 ? `через ${daysWord(daysTo(c.last.start))}` : "сьогодні") : null} /> : <span className="muted">—</span>}</td>
                <td>{c.interest ? <Trip title={c.interest.title} note={c.interest.start && daysTo(c.interest.start) > 0 ? `через ${daysWord(daysTo(c.interest.start))}` : null} /> : <span className="muted">—</span>}</td>
                <td className={c.responsibleUserId ? undefined : "muted"}>{userName(c.responsibleUserId)}</td>
                <td className="muted">{c.lastActivityAt ? dateTime(c.lastActivityAt) : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {hasF && data && <div className="small muted" style={{ marginTop: 8 }}>Знайдено: {data.length}{data.length >= 500 ? " (показано перші 500)" : ""}</div>}
      {saving && <SaveClusterModal filter={cleanFilter({ ...filter, q: undefined, customersOnly: all ? undefined : true })} onClose={() => setSaving(false)} onSaved={() => { setSaving(false); router.push("/clusters"); }} />}
      {adding && <NewClientModal onClose={() => setAdding(false)} onCreated={(id) => { setAdding(false); tabs.open(id); }} />}
    </div>
  );
}

/**
 * Можливі дублі списком (запис 106): галочка на кожній парі, дії для вибраних або для всіх одразу.
 * Обʼєднання можна скасувати на сторінці клієнта («Обʼєднані картки» → «Розʼєднати»).
 */
function DuplicatesCard({ dups, onDone }: { dups: Duplicate[]; onDone: () => void }) {
  const tabs = useTabs();
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const ids = dups.map((d) => d.id);
  const chosen = ids.filter((id) => sel.has(id));
  const allOn = chosen.length === ids.length;
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  async function run(action: "merge" | "dismiss", list: string[]) {
    if (!list.length) return;
    const n = list.length;
    const ok = await askConfirm(action === "merge"
      ? { title: `Обʼєднати ${n} ${n === 1 ? "пару" : "пар"}?`, text: "Друга картка кожної пари переїде в першу разом з перепискою й угодами. Розʼєднати можна на сторінці клієнта.", ok: "Обʼєднати" }
      : { title: `Не обʼєднувати ${n} ${n === 1 ? "пару" : "пар"}?`, text: "Підказки зникнуть зі списку, картки лишаться окремими.", ok: "Не обʼєднувати" });
    if (!ok) return;
    setBusy(true);
    try {
      const r = await api<{ done: number; failed: { id: string; message: string }[] }>("/api/duplicates", { body: { action, ids: list } });
      toast(`${action === "merge" ? "Обʼєднано" : "Прибрано"}: ${r.done}${r.failed.length ? `. Не вдалося: ${r.failed.length} (${r.failed[0]!.message})` : ""}`, r.failed.length > 0);
      setSel(new Set()); onDone();
    } catch (e) { toast((e as ApiError).message, true); }
    setBusy(false);
  }
  return (
    <div className="card" style={{ marginBottom: 20 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <h3 style={{ flex: 1 }}>Можливі дублі · {dups.length}</h3>
        <button className="btn btn-sm" disabled={busy} onClick={() => run("merge", ids)}>Обʼєднати всі</button>
        <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => run("dismiss", ids)}>Не обʼєднувати жодну</button>
        <button className="btn btn-sm btn-ghost" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? "Згорнути" : "Переглянути список"}</button>
      </div>
      {open && <>
        <div className="dups-bar">
          <label className="small"><input type="checkbox" checked={allOn} onChange={() => setSel(allOn ? new Set() : new Set(ids))} /> Вибрати всі</label>
          <span className="small muted">Вибрано: {chosen.length}</span>
          <span className="spacer" />
          <button className="btn btn-sm btn-primary" disabled={busy || !chosen.length} onClick={() => run("merge", chosen)}>Обʼєднати</button>
          <button className="btn btn-sm" disabled={busy || !chosen.length} onClick={() => run("dismiss", chosen)}>Не обʼєднувати</button>
        </div>
        <div className="dups-list">
          {dups.map((d) => (
            <label key={d.id} className={`dup-item${sel.has(d.id) ? " on" : ""}`}>
              <input type="checkbox" checked={sel.has(d.id)} onChange={() => toggle(d.id)} />
              <button className="link-btn" onClick={(e) => { e.preventDefault(); tabs.open(d.clientA, d.nameA); }}><b>{d.nameA}</b></button>
              <Icon name="merge" size={14} />
              <button className="link-btn" onClick={(e) => { e.preventDefault(); tabs.open(d.clientB, d.nameB); }}><b>{d.nameB}</b></button>
              <span className="small muted ellipsis" style={{ flex: 1 }}>{d.reason}</span>
            </label>
          ))}
        </div>
      </>}
    </div>
  );
}

/** Броні без переписки (запис 152): чий це може бути чат. На одну бронь буває кілька кандидатів, тому лише поодинці */
function NoChatCard({ dups, onDone }: { dups: Duplicate[]; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="card" style={{ marginBottom: 20 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <h3 style={{ flex: 1 }}>Броні без переписки: знайшлися схожі чати · {new Set(dups.map((d) => d.clientA)).size}</h3>
        <button className="btn btn-sm btn-ghost" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? "Згорнути" : "Переглянути список"}</button>
      </div>
      {open && <div style={{ marginTop: 10, maxHeight: 520, overflowY: "auto" }}>{dups.map((d) => <DupRow key={d.id} d={d} onDone={onDone} />)}</div>}
    </div>
  );
}

/** Рядок підказки дубля: обʼєднати в першу картку або прибрати */
export function DupRow({ d, onDone }: { d: Duplicate; onDone: () => void }) {
  const tabs = useTabs();
  const [busy, setBusy] = useState(false);
  async function merge() {
    if (!(await askConfirm({ title: "Обʼєднати картки?", text: `«${d.nameB}» переїде в картку «${d.nameA}». Скасувати можна на сторінці клієнта.`, ok: "Обʼєднати" }))) return;
    setBusy(true);
    try { await api(`/api/clients/${d.clientA}/merge`, { body: { otherClientId: d.clientB, reason: d.reason } }); toast("Картки обʼєднано"); onDone(); }
    catch (e) { toast((e as ApiError).message, true); }
    setBusy(false);
  }
  async function dismiss() {
    setBusy(true);
    try { await api(`/api/duplicates/${d.id}/dismiss`, { method: "POST" }); onDone(); } catch (e) { toast((e as ApiError).message, true); }
    setBusy(false);
  }
  return (
    <div style={{ display: "flex", gap: 12, alignItems: "center", padding: "10px 0", borderTop: "1px solid var(--hairline-soft)", flexWrap: "wrap" }}>
      <button className="link-btn dup-name" onClick={() => tabs.open(d.clientA, d.nameA)}><b>{d.nameA}</b></button>
      <Icon name="merge" size={16} />
      <button className="link-btn dup-name" onClick={() => tabs.open(d.clientB, d.nameB)}><b>{d.nameB}</b></button>
      <span className="small muted" style={{ flex: "1 1 240px" }}>{d.reason}</span>
      <span style={{ display: "flex", gap: 12 }}>
        <button className="btn btn-sm" disabled={busy} onClick={merge}>Обʼєднати</button>
        <button className="btn btn-sm btn-ghost" disabled={busy} onClick={dismiss}>Це різні люди</button>
      </span>
    </div>
  );
}

function NewClientModal({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const [f, setF] = useState({ displayName: "", phone: "", email: "" });
  const [busy, setBusy] = useState(false);
  async function save() {
    if (!f.displayName.trim()) return toast("Вкажіть імʼя", true);
    setBusy(true);
    try {
      const c = await api<{ id: string }>("/api/clients", { body: { displayName: f.displayName.trim(), phone: f.phone || null, email: f.email || null } });
      onCreated(c.id);
    } catch (e) { toast((e as ApiError).message, true); setBusy(false); }
  }
  return (
    <Modal title="Новий клієнт" onClose={onClose} footer={<><button className="btn btn-ghost" onClick={onClose}>Скасувати</button><button className="btn btn-primary" disabled={busy} onClick={save}>Створити</button></>}>
      <div className="field"><label className="label">Імʼя</label><input className="input" autoFocus value={f.displayName} onChange={(e) => setF({ ...f, displayName: e.target.value })} /></div>
      <div className="field"><label className="label">Телефон</label><input className="input" placeholder="+380…" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></div>
      <div className="field"><label className="label">Email</label><input className="input" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></div>
    </Modal>
  );
}

export const CLIENT_FIELDS: FilterField[] = ["tags", "direction", "source", "responsible", "status", "created", "messages", "utm", "platforms", "excluded"];
/** Кластери - по всіх людях (запис 115): ще воронка з етапами, інтерес до виїзду і перемикач «лише з авансом» */
export const CLUSTER_FIELDS: FilterField[] = ["pipeline", "stages", "interest", ...CLIENT_FIELDS, "customers"];

export function SaveClusterModal({ filter, onClose, onSaved }: { filter: Filter; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try { await api("/api/clusters", { body: { name: name.trim(), filters: filter } }); toast("Кластер збережено"); onSaved(); }
    catch (e) { toast((e as ApiError).message, true); setBusy(false); }
  }
  return (
    <Modal title="Новий кластер" onClose={onClose} footer={<><button className="btn btn-ghost" onClick={onClose}>Скасувати</button><button className="btn btn-primary" disabled={busy || !name.trim()} onClick={save}>Зберегти</button></>}>
      <div className="field"><label className="label">Назва</label><input className="input" autoFocus placeholder="Наприклад: Японія, цікавились у 2026" value={name} onChange={(e) => setName(e.target.value)} /></div>
    </Modal>
  );
}
