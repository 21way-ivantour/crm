"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import type { QuickData, QuickReply } from "../domain/quickReplies";
import { fillTemplate, QUICK_KEYS } from "../lib/quickFill";
import { api, ApiError } from "./api";
import { askConfirm, Icon, Modal, toast } from "./components";
import { canExtra, useMe } from "./Shell";
import type { Direction } from "./types";
import { useData, useRef0 } from "./useData";

const INVITE_KEY = "crm.invite";
/** З «Кого запросити» людину відкривають заради конкретного заїзду - його дані й підставляємо */
export function rememberInvite(departureId: string, clientIds: string[]) {
  try { localStorage.setItem(INVITE_KEY, JSON.stringify({ departureId, clientIds, at: Date.now() })); } catch { /* сховище недоступне - заїзд оберуть вручну */ }
}
function invitedTo(clientId: string): string | null {
  try {
    const v = JSON.parse(localStorage.getItem(INVITE_KEY) ?? "null") as { departureId: string; clientIds: string[]; at: number } | null;
    return v && Date.now() - v.at < 12 * 3600_000 && v.clientIds.includes(clientId) ? v.departureId : null;
  } catch { return null; }
}

/** Швидкі відповіді над полем вводу (записи 120, 133): вставити в повідомлення або скопіювати, щоб надіслати з Instagram */
export function QuickReplies({ clientId, dealId, onInsert }: { clientId: string; dealId?: string; onInsert: ((text: string) => void) | null }) {
  const me = useMe();
  const { data, reload } = useData<QuickData>(`/api/quick-replies?client=${clientId}${dealId ? `&deal=${dealId}` : ""}`);
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [edit, setEdit] = useState<QuickReply | "new" | null>(null);
  const deps = data?.departures ?? [];
  const auto = useMemo(() => {
    if (!data) return "";
    const want = invitedTo(clientId) ?? data.departureId;
    return (deps.find((d) => d.id === want) ?? deps.find((d) => d.directionId === data.directionId && d.directionId && (d.free ?? 1) > 0) ?? null)?.id ?? "";
  }, [data, clientId]); // eslint-disable-line react-hooks/exhaustive-deps
  const depId = picked ?? auto;
  const dep = deps.find((d) => d.id === depId) ?? null;
  const direction = dep?.directionId ?? data?.directionId ?? null;
  const term = q.trim().toLowerCase();
  const items = (data?.items ?? []).filter((r) => !term || `${r.title} ${r.text} ${r.direction ?? ""}`.toLowerCase().includes(term));
  // Спершу тексти напрямку цієї угоди, далі загальні, далі решта напрямків
  const groups = [
    { name: items.find((r) => r.directionId && r.directionId === direction)?.direction ?? "", rows: items.filter((r) => r.directionId && r.directionId === direction) },
    { name: "Загальні", rows: items.filter((r) => !r.directionId) },
    ...[...new Set(items.filter((r) => r.directionId && r.directionId !== direction).map((r) => r.direction!))].map((name) => ({ name, rows: items.filter((r) => r.direction === name && r.directionId !== direction) })),
  ].filter((g) => g.rows.length);

  function filled(r: QuickReply) { return fillTemplate(r.text, { ...(dep?.values ?? {}), "імʼя": data?.name ?? null }); }
  async function copy(r: QuickReply) {
    const f = filled(r);
    if (f.missing.length) return toast(`Не вистачає: ${f.missing.join(", ")}`, true);
    try { await navigator.clipboard.writeText(f.text); toast("Скопійовано"); } catch { toast("Браузер не дав скопіювати", true); }
  }

  return (
    <div className="quick">
      <div className="quick-head">
        <input className="input sm" placeholder="Пошук" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Пошук швидкої відповіді" />
        <select className="select sm" value={depId} onChange={(e) => setPicked(e.target.value)} aria-label="Заїзд, дані якого підставити">
          <option value="">Заїзд не обрано</option>
          {deps.map((d) => <option key={d.id} value={d.id}>{d.title} · {d.values["дати"]}{d.free != null ? ` · ${d.values["місця"]}` : ""}</option>)}
        </select>
        <button className="btn btn-sm" onClick={() => setEdit("new")}><Icon name="plus" size={16} /> Нова</button>
      </div>
      <div className="quick-list">
        {!data ? <div className="muted">Завантаження…</div> : !groups.length ? <div className="muted">Нічого не знайдено</div> : groups.map((g) => (
          <div key={g.name}>
            <div className="quick-group">{g.name}</div>
            {g.rows.map((r) => (
              <div key={r.id} className="quick-row">
                <div className="quick-body">
                  <b>{r.title}</b>{!r.shared && <span className="pill">Моя</span>}
                  <div className="quick-text">{filled(r).text}</div>
                </div>
                {r.canEdit && <button className="icon-btn" aria-label={`Змінити: ${r.title}`} title="Змінити" onClick={() => setEdit(r)}><Icon name="note" size={16} /></button>}
                <button className="btn btn-xs btn-ghost" onClick={() => copy(r)}>Копіювати</button>
                {onInsert && <button className="btn btn-xs" onClick={() => onInsert(filled(r).text)}>Вставити</button>}
              </div>
            ))}
          </div>
        ))}
      </div>
      {edit && <QuickReplyModal item={edit === "new" ? null : edit} directionId={direction} canShare={canExtra(me, "quick_replies")} onClose={() => setEdit(null)} onDone={() => { setEdit(null); reload(); }} />}
    </div>
  );
}

function QuickReplyModal({ item, directionId, canShare, onClose, onDone }: { item: QuickReply | null; directionId: string | null; canShare: boolean; onClose: () => void; onDone: () => void }) {
  const directions = useRef0<Direction[]>("/api/directions");
  const [title, setTitle] = useState(item?.title ?? "");
  const [text, setText] = useState(item?.text ?? "");
  const [dir, setDir] = useState<string>(item ? item.directionId ?? "" : directionId ?? "");
  const [shared, setShared] = useState(item?.shared ?? false);
  const [busy, setBusy] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const caret = useRef<number | null>(null);
  useEffect(() => { if (caret.current != null) { area.current?.focus(); area.current?.setSelectionRange(caret.current, caret.current); caret.current = null; } }, [text]);
  function put(k: string) {
    const el = area.current, a = el?.selectionStart ?? text.length, b = el?.selectionEnd ?? a;
    caret.current = a + k.length + 2;
    setText(`${text.slice(0, a)}{${k}}${text.slice(b)}`);
  }
  async function run(fn: () => Promise<unknown>, done: string) {
    setBusy(true);
    try { await fn(); toast(done); onDone(); } catch (e) { toast((e as ApiError).message, true); setBusy(false); }
  }
  const save = () => run(() => api(item ? `/api/quick-replies/${item.id}` : "/api/quick-replies", { method: item ? "PUT" : "POST", body: { title, text, directionId: dir || null, shared } }), "Збережено");
  async function remove() {
    if (item && await askConfirm({ title: `Видалити «${item.title}»?`, text: item.shared ? "Текст зникне в усіх менеджерів." : undefined, ok: "Видалити", danger: true })) void run(() => api(`/api/quick-replies/${item.id}`, { method: "DELETE" }), "Видалено");
  }
  return (
    <Modal title={item ? "Змінити швидку відповідь" : "Нова швидка відповідь"} onClose={onClose}
      footer={<>{item && <button className="btn btn-ghost" disabled={busy} onClick={remove} style={{ marginRight: "auto" }}>Видалити</button>}<button className="btn" onClick={onClose}>Скасувати</button><button className="btn btn-primary" disabled={busy || !title.trim() || !text.trim()} onClick={save}>Зберегти</button></>}>
      <div className="field"><label className="label" htmlFor="qr-title">Назва</label><input id="qr-title" className="input" maxLength={80} value={title} onChange={(e) => setTitle(e.target.value)} autoFocus /></div>
      <div className="field">
        <label className="label" htmlFor="qr-text">Текст</label>
        <textarea id="qr-text" ref={area} className="textarea" rows={6} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} />
        <div className="chips step-chips">{QUICK_KEYS.map((k) => <button key={k} type="button" className="chip" onMouseDown={(e) => e.preventDefault()} onClick={() => put(k)}>{`{${k}}`}</button>)}</div>
      </div>
      <div className="field"><label className="label" htmlFor="qr-dir">Напрямок</label>
        <select id="qr-dir" className="select" value={dir} onChange={(e) => setDir(e.target.value)}><option value="">Загальна</option>{directions?.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select>
      </div>
      {canShare && <label className="check-line"><input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} /> Для всіх менеджерів</label>}
    </Modal>
  );
}
