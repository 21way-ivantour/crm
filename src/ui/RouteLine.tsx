"use client";
import { useState } from "react";
import { AIRPORTS } from "../lib/airports";
import { api, ApiError } from "./api";
import { askConfirm, Icon, toast } from "./components";
import type { Member, Ticket } from "./MembersBox";
import { canDo, useMe } from "./Shell";

const isImage = (t: Ticket) => /^image\/(png|jpe?g|webp|gif)$/i.test(t.mime);

/** Дорога учасника (запис 146): звідки летить, маршрут і скриншоти квитків - видно в картці без відкриття всіх полів */
export function RouteLine({ m, people, onSaved }: { m: Member; people: Member[]; onSaved: () => void }) {
  const me = useMe();
  const canEdit = canDo(me, "bookings", "edit");
  const [open, setOpen] = useState(false);
  const empty = !m.flyFrom && !m.route && !m.tickets.length;
  if (open) return <RouteForm m={m} people={people} onClose={() => setOpen(false)} onSaved={onSaved} />;
  if (empty && !canEdit) return null;
  return (
    <div className="route-line">
      <button className="route-text small" disabled={!canEdit} onClick={() => setOpen(true)} title={canEdit ? "Змінити маршрут" : undefined}>
        <Icon name="plane" size={15} />
        {empty ? <span className="muted">Звідки летить</span> : <span>{m.flyFrom && <b>{m.flyFrom}</b>}{m.route && <span className="route-legs">{m.route}</span>}{!m.flyFrom && !m.route && "Квитки"}</span>}
      </button>
      {m.tickets.length > 0 && <div className="route-files">{m.tickets.map((t) => <TicketThumb key={t.id} t={t} />)}</div>}
    </div>
  );
}

function TicketThumb({ t, onRemove }: { t: Ticket; onRemove?: () => void }) {
  const url = `/api/documents/${t.id}`;
  return (
    <span className="ticket">
      <a href={url} target="_blank" rel="noreferrer" title={t.fileName ?? "Квиток"}>
        {isImage(t) ? <img src={url} alt={t.fileName ?? "Квиток"} loading="lazy" /> : <><Icon name="note" size={16} /><span className="ellipsis">{t.fileName ?? "файл"}</span></>}
      </a>
      {onRemove && <button className="icon-btn xs" aria-label="Видалити файл" title="Видалити" onClick={onRemove}>×</button>}
    </span>
  );
}

function RouteForm({ m, people, onClose, onSaved }: { m: Member; people: Member[]; onClose: () => void; onSaved: () => void }) {
  const [flyFrom, setFlyFrom] = useState(m.flyFrom ?? "");
  const [route, setRoute] = useState(m.route ?? "");
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    try {
      const booking = { flyFrom: flyFrom.trim() || null, route: route.trim() || null };
      for (const p of all ? people : [m]) await api(`/api/bookings/${p.id}/member`, { method: "PUT", body: { booking } });
      toast("Маршрут збережено"); onSaved(); onClose();
    } catch (e) { toast((e as ApiError).message, true); setBusy(false); }
  }
  async function upload(files: File[]) {
    if (!files.length) return;
    const fd = new FormData();
    for (const f of files) fd.append("files", f);
    setBusy(true);
    try {
      const r = await fetch(`/api/bookings/${m.id}/tickets`, { method: "POST", body: fd });
      if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: { message?: string } }).error?.message ?? "Не вдалося завантажити");
      toast("Файл збережено"); onSaved();
    } catch (e) { toast((e as Error).message, true); }
    setBusy(false);
  }
  async function remove(t: Ticket) {
    if (!(await askConfirm({ title: "Видалити файл?", text: `«${t.fileName ?? "Квиток"}» зникне з картки клієнта.`, ok: "Видалити" }))) return;
    try { await api(`/api/documents/${t.id}`, { method: "DELETE" }); onSaved(); } catch (e) { toast((e as ApiError).message, true); }
  }

  return (
    <div className="route-form" onPaste={(e) => { const f = [...e.clipboardData.files]; if (f.length) { e.preventDefault(); upload(f); } }}>
      <div className="field"><label className="label" htmlFor={`fly-${m.id}`}>Звідки летить</label>
        <input id={`fly-${m.id}`} className="input" autoFocus list="airports" maxLength={200} placeholder="Місто або аеропорт" value={flyFrom} onChange={(e) => setFlyFrom(e.target.value)} />
        <datalist id="airports">{AIRPORTS.map((a) => <option key={a} value={a} />)}</datalist></div>
      <div className="field"><label className="label" htmlFor={`route-${m.id}`}>Маршрут</label>
        <textarea id={`route-${m.id}`} className="textarea" rows={3} maxLength={2000} placeholder={"Рейси, дати, пересадки"} value={route} onChange={(e) => setRoute(e.target.value)} /></div>
      <div className="route-files">
        {m.tickets.map((t) => <TicketThumb key={t.id} t={t} onRemove={() => remove(t)} />)}
        <label className={`btn btn-sm${busy ? " disabled" : ""}`} title="Або вставте скриншот: Ctrl+V">
          <Icon name="clip" size={14} /> Скриншот або квиток
          <input type="file" multiple hidden accept="image/*,.pdf" disabled={busy} onChange={(e) => { upload([...(e.target.files ?? [])]); e.target.value = ""; }} />
        </label>
      </div>
      {people.length > 1 && <label className="check-line"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Такий самий маршрут в усіх учасників</label>}
      <div className="route-acts">
        <button className="btn btn-sm btn-ghost" onClick={onClose}>Закрити</button>
        <button className="btn btn-sm btn-primary" disabled={busy} onClick={save}>Зберегти</button>
      </div>
    </div>
  );
}
