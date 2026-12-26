"use client";
/** Задача: створення, правка й перенесення (запис 151); відкриті задачі клієнта над перепискою */
import { useState } from "react";
import { api, ApiError } from "./api";
import { askConfirm, Icon, Modal, toast } from "./components";
import { dateTime } from "./format";
import { canDo, useMe } from "./Shell";
import type { UserLite } from "./types";
import { useData, useRef0 } from "./useData";

export type Task = {
  id: string; title: string; description: string | null; dueAt: string | null; assigneeUserId: string | null;
  clientId: string | null; clientName: string | null; dealId: string | null; status: "open" | "done" | "cancelled"; kind: string; completedAt: string | null;
};
export type TaskTemplate = { id: string; title: string; dueInMinutes: number | null };

export function toLocalInput(d: Date) {
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
const UNITS = [{ v: 1, label: "хв" }, { v: 60, label: "год" }, { v: 1440, label: "дн" }];
export function dueLabel(m: number) {
  if (m === 0) return "одразу";
  const u = [...UNITS].reverse().find((x) => m % x.v === 0)!;
  return `через ${m / u.v} ${u.label}`;
}

/** Без task - нова задача, з task - правка: текст, деталі, термін, виконавець; можна й прибрати */
export function TaskModal({ task, clientId, dealId, onClose, onDone }: { task?: Task; clientId?: string | null; dealId?: string | null; onClose: () => void; onDone: () => void }) {
  const me = useMe();
  const users = useRef0<UserLite[]>("/api/users") ?? [];
  const templates = useRef0<TaskTemplate[]>(task ? null : "/api/task-templates");
  const [f, setF] = useState({ title: task?.title ?? "", description: task?.description ?? "", dueAt: task?.dueAt ? toLocalInput(new Date(task.dueAt)) : "", assigneeUserId: task ? task.assigneeUserId ?? "" : me.id });
  const [busy, setBusy] = useState(false);
  function applyTpl(id: string) {
    const t = templates?.find((x) => x.id === id);
    if (t) setF({ ...f, title: t.title, dueAt: t.dueInMinutes != null ? toLocalInput(new Date(Date.now() + t.dueInMinutes * 60000)) : f.dueAt });
  }
  async function run(what: () => Promise<unknown>, done: string) {
    setBusy(true);
    try { await what(); toast(done); onDone(); }
    catch (e) { toast((e as ApiError).message, true); setBusy(false); }
  }
  function save() {
    if (!f.title.trim()) return toast("Вкажіть, що зробити", true);
    const b = { title: f.title.trim(), description: f.description.trim() || null, dueAt: f.dueAt ? new Date(f.dueAt).toISOString() : null, assigneeUserId: f.assigneeUserId || null };
    void run(() => (task ? api(`/api/tasks/${task.id}`, { method: "PATCH", body: b }) : api("/api/tasks", { body: { ...b, clientId: clientId ?? null, dealId: dealId ?? null } })), task ? "Задачу змінено" : "Задачу створено");
  }
  async function remove() {
    if (await askConfirm({ title: "Видалити задачу?", text: `«${task!.title}» зникне зі списків.`, ok: "Видалити", danger: true })) void run(() => api(`/api/tasks/${task!.id}`, { method: "PATCH", body: { status: "cancelled" } }), "Задачу видалено");
  }
  return (
    <Modal title={task ? "Змінити задачу" : "Нова задача"} onClose={onClose} footer={<>
      {task && <button className="btn btn-ghost" style={{ color: "var(--error)", marginRight: "auto" }} disabled={busy} onClick={remove}>Видалити</button>}
      <button className="btn btn-ghost" onClick={onClose}>Скасувати</button><button className="btn btn-primary" disabled={busy} onClick={save}>{task ? "Зберегти" : "Створити"}</button>
    </>}>
      {templates && templates.length > 0 && <div className="field"><label className="label">Шаблон</label>
        <select className="select" defaultValue="" onChange={(e) => applyTpl(e.target.value)}>
          <option value="">Своя задача</option>
          {templates.map((t) => <option key={t.id} value={t.id}>{t.title}{t.dueInMinutes != null ? ` · ${dueLabel(t.dueInMinutes)}` : ""}</option>)}
        </select></div>}
      {task?.clientName && <div className="field small muted">{task.clientName}</div>}
      <div className="field"><label className="label" htmlFor="task-title">Що зробити</label><input id="task-title" className="input" autoFocus value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter") save(); }} /></div>
      <div className="field"><label className="label" htmlFor="task-desc">Деталі</label><textarea id="task-desc" className="textarea" rows={3} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></div>
      <div className="grid-2" style={{ gap: 10 }}>
        <div className="field"><label className="label" htmlFor="task-due">Термін</label><input id="task-due" className="input" type="datetime-local" value={f.dueAt} onChange={(e) => setF({ ...f, dueAt: e.target.value })} /></div>
        <div className="field"><label className="label" htmlFor="task-who">Виконавець</label>
          <select id="task-who" className="select" value={f.assigneeUserId} onChange={(e) => setF({ ...f, assigneeUserId: e.target.value })}>
            {!f.assigneeUserId && <option value="">Не призначено</option>}
            {users.map((u) => <option key={u.id} value={u.id}>{u.fullName}</option>)}
          </select>
        </div>
      </div>
    </Modal>
  );
}

const SHOWN = 3;
/** Відкриті задачі клієнта - над перепискою, щоб їх було видно під час відповіді */
export function ClientTasks({ clientId, rev, users, onChanged }: { clientId: string; rev: number; users: UserLite[]; onChanged: () => void }) {
  const me = useMe();
  const { data, reload, setData } = useData<Task[]>(canDo(me, "tasks", "view") ? `/api/tasks?clientId=${clientId}&status=open&rev=${rev}` : null, 30000, { keep: true });
  const [edit, setEdit] = useState<Task | null>(null);
  const [all, setAll] = useState(false);
  const can = canDo(me, "tasks", "edit");
  if (!data?.length) return null;
  const list = all ? data : data.slice(0, SHOWN);
  async function done(t: Task) {
    setData(data!.filter((x) => x.id !== t.id));
    try { await api(`/api/tasks/${t.id}`, { method: "PATCH", body: { status: "done" } }); toast("Виконано"); }
    catch (e) { toast((e as ApiError).message, true); }
    reload(); onChanged();
  }
  return (
    <div className="client-tasks" aria-label="Відкриті задачі">
      {list.map((t) => {
        const late = !!t.dueAt && +new Date(t.dueAt) < Date.now();
        return (
          <div key={t.id} className="client-task">
            <button className="check" disabled={!can} aria-label="Виконано" title="Виконано" onClick={() => done(t)}><Icon name="check" size={14} stroke={2.4} /></button>
            <span className="ellipsis client-task-title" title={t.description ? `${t.title}\n${t.description}` : t.title}>{t.title}{t.description && <span className="muted"> · {t.description}</span>}</span>
            {t.assigneeUserId && t.assigneeUserId !== me.id && <span className="small muted nowrap">{users.find((u) => u.id === t.assigneeUserId)?.fullName}</span>}
            <span className={`small nowrap ${late ? "late" : "muted"}`}>{t.dueAt ? dateTime(t.dueAt) : "без терміну"}</span>
            {can && <button className="btn btn-xs" onClick={() => setEdit(t)}><Icon name="pencil" size={12} /> Змінити</button>}
          </div>
        );
      })}
      {data.length > SHOWN && <button className="link-muted small" onClick={() => setAll(!all)}>{all ? "Згорнути" : `Ще ${data.length - SHOWN}`}</button>}
      {edit && <TaskModal task={edit} onClose={() => setEdit(null)} onDone={() => { setEdit(null); reload(); onChanged(); }} />}
    </div>
  );
}
