"use client";
import { useState } from "react";
import { api, ApiError } from "./api";
import { askConfirm, askText, Icon, Modal, toast } from "./components";
import type { Pipeline } from "./types";

type StageEdit = { id: string | null; code: string | null; name: string; color: string; kind: "open" | "won" | "lost" };
const KIND: Record<StageEdit["kind"], string> = { open: "Робочий", won: "Успішно", lost: "Відмова" };
const MAIN_PROTECTED = ["subscribed", "new_inquiry", "in_work", "qualification", "followup", "no_answer", "won", "lost"];
const isProtected = (pipelineCode: string, code: string | null) =>
  !!code && (code === "won" || code === "lost" || (pipelineCode === "main" && MAIN_PROTECTED.includes(code)));
const PALETTE = ["#9CA3AF", "#3B82F6", "#6366F1", "#8B5CF6", "#14B8A6", "#1F9D55", "#F28C28", "#F59E0B", "#EF4444", "#EC4899"];

/** Шестерня у «Угоди»: назва воронки, етапи (назва, колір, тип, порядок), архів (запис 20, рішення 16) */
export function PipelineSettingsModal({ pipeline, onClose, onSaved }: { pipeline: Pipeline; onClose: () => void; onSaved: (code?: string) => void }) {
  const [name, setName] = useState(pipeline.name);
  const [stages, setStages] = useState<StageEdit[]>(() => pipeline.stages.map((s, i) => ({ id: s.id, code: s.code, name: s.name, color: s.color ?? PALETTE[i % PALETTE.length]!, kind: s.kind })));
  const [drag, setDrag] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const upd = (i: number, patch: Partial<StageEdit>) => setStages(stages.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const moveTo = (from: number, to: number) => {
    if (from === to || to < 0 || to >= stages.length) return;
    const next = [...stages];
    const [x] = next.splice(from, 1);
    next.splice(to, 0, x!);
    setStages(next);
  };
  function add() {
    const firstClosed = stages.findIndex((s) => s.kind !== "open");
    const at = firstClosed === -1 ? stages.length : firstClosed;
    const next = [...stages];
    next.splice(at, 0, { id: null, code: null, name: "Новий етап", color: PALETTE[stages.length % PALETTE.length]!, kind: "open" });
    setStages(next);
  }
  async function save() {
    setBusy(true);
    try {
      await api(`/api/pipelines/${pipeline.id}`, { method: "PATCH", body: { name, stages: stages.map((s) => ({ id: s.id, name: s.name, color: s.color, kind: s.kind })) } });
      toast("Воронку збережено"); onSaved(pipeline.code);
    } catch (e) { toast((e as ApiError).message, true); setBusy(false); }
  }
  async function archive() {
    if (!(await askConfirm({ title: `Прибрати воронку «${pipeline.name}» в архів?`, text: "Вона зникне з дошки, історія збережеться.", ok: "В архів" }))) return;
    try { await api(`/api/pipelines/${pipeline.id}`, { method: "PATCH", body: { isActive: false } }); toast("Воронку прибрано в архів"); onSaved("main"); }
    catch (e) { toast((e as ApiError).message, true); }
  }
  return (
    <Modal wide title="Налаштування воронки" onClose={onClose} footer={<>
      {pipeline.code !== "main" && <button className="btn btn-ghost" style={{ marginRight: "auto" }} onClick={archive}>В архів</button>}
      <button className="btn btn-ghost" onClick={onClose}>Скасувати</button>
      <button className="btn btn-primary" disabled={busy} onClick={save}>Зберегти</button>
    </>}>
      <div className="field"><label className="label">Назва воронки</label><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></div>
      <div style={{ display: "flex", alignItems: "center", margin: "8px 0" }}>
        <h3 style={{ flex: 1 }}>Етапи</h3>
        <button className="btn btn-sm" onClick={add}><Icon name="plus" size={14} /> Етап</button>
      </div>
      <div className="small muted" style={{ marginBottom: 8 }}>Перетягніть рядок, щоб змінити порядок. Етапи із замком використовує автоматика: їх можна перейменувати й перефарбувати, але не видалити. Етап з угодами видалити не вийде - спершу перенесіть угоди.</div>
      {stages.map((s, i) => {
        const prot = isProtected(pipeline.code, s.code);
        return (
          <div key={s.id ?? `new-${i}`} className={`stage-row ${over === i && drag !== null && drag !== i ? "over" : ""}`} draggable
            onDragStart={(e) => { e.dataTransfer.setData("text/plain", String(i)); setDrag(i); }}
            onDragOver={(e) => { e.preventDefault(); setOver(i); }}
            onDrop={(e) => { e.preventDefault(); if (drag !== null) moveTo(drag, i); setDrag(null); setOver(null); }}
            onDragEnd={() => { setDrag(null); setOver(null); }}>
            <span className="grip" aria-hidden>⋮⋮</span>
            <input type="color" value={s.color} onChange={(e) => upd(i, { color: e.target.value })} aria-label="Колір етапу" />
            <input className="input" style={{ flex: 1 }} value={s.name} onChange={(e) => upd(i, { name: e.target.value })} aria-label="Назва етапу" />
            <select className="select" style={{ width: 130 }} value={s.kind} disabled={prot} onChange={(e) => upd(i, { kind: e.target.value as StageEdit["kind"] })} aria-label="Тип етапу">
              {Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
            <button className="icon-btn" title="Вище" aria-label="Вище" onClick={() => moveTo(i, i - 1)} disabled={i === 0}><span style={{ display: "inline-flex", transform: "rotate(90deg)" }}><Icon name="back" size={14} /></span></button>
            {prot ? <span className="icon-btn" title="Системний етап" aria-label="Системний етап" style={{ background: "transparent" }}>🔒</span>
              : <button className="icon-btn" title="Видалити етап" aria-label="Видалити етап" onClick={() => setStages(stages.filter((_, j) => j !== i))}><Icon name="trash" size={14} /></button>}
          </div>
        );
      })}
    </Modal>
  );
}

export function NewPipelineModal({ pipelines, onClose, onCreated }: { pipelines: Pipeline[]; onClose: () => void; onCreated: (code: string) => void }) {
  const [name, setName] = useState("");
  const [copy, setCopy] = useState("");
  const [busy, setBusy] = useState(false);
  async function create() {
    setBusy(true);
    try { const p = await api<{ code: string }>("/api/pipelines", { body: { name, copyFromCode: copy || null } }); toast("Воронку створено"); onCreated(p.code); }
    catch (e) { toast((e as ApiError).message, true); setBusy(false); }
  }
  return (
    <Modal title="Нова воронка" onClose={onClose} footer={<><button className="btn btn-ghost" onClick={onClose}>Скасувати</button><button className="btn btn-primary" disabled={busy || !name.trim()} onClick={create}>Створити</button></>}>
      <div className="field"><label className="label">Назва</label><input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Наприклад, Корпоративні тури" /></div>
      <div className="field"><label className="label">Етапи</label>
        <select className="select" value={copy} onChange={(e) => setCopy(e.target.value)}>
          <option value="">Стандартні: Нове звернення, В роботі, Успішно, Відмова</option>
          {pipelines.map((p) => <option key={p.code} value={p.code}>Скопіювати з «{p.name}»</option>)}
        </select>
      </div>
      <div className="small muted">Нові звернення автоматично падають у «Продажі». У нову воронку угоди додаються вручну.</div>
    </Modal>
  );
}
