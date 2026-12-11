"use client";
import { useState } from "react";
import { api, ApiError } from "./api";
import { Empty, Icon, Modal, toast } from "./components";
import { dateTime } from "./format";
import { DateRange } from "./FilterPanel";
import { canDo, canExtra, useMe, useTabs } from "./Shell";
import type { UserLite } from "./types";
import { invalidateRef, useData, useRef0 } from "./useData";

type Task = {
  id: string; title: string; description: string | null; dueAt: string | null; assigneeUserId: string | null;
  clientId: string | null; clientName: string | null; dealId: string | null; status: "open" | "done" | "cancelled"; kind: string; completedAt: string | null;
};
type TaskTemplate = { id: string; title: string; dueInMinutes: number | null };
type When = "any" | "today" | "overdue" | "range";
const KIND: Record<string, string> = { reply: "Відповідь", birthday: "День народження", manual: "Вручну" };

/** Задачі: мої / усі, прострочені зверху, відмітка «виконано» одним кліком */
export function TasksScreen() {
  const me = useMe();
  const users = useRef0<UserLite[]>("/api/users");
  const tabs = useTabs();
  const [who, setWho] = useState<string>("mine"); // mine | all | <id менеджера>
  const [when, setWhen] = useState<When>("any");
  const [range, setRange] = useState<{ from?: string; to?: string }>({});
  const [tplOpen, setTplOpen] = useState(false);
  const [status, setStatus] = useState<"open" | "done">("open");
  const [adding, setAdding] = useState(false);
  const qs = new URLSearchParams({ status });
  if (who === "mine") qs.set("mine", "1"); else if (who !== "all") qs.set("assignee", who);
  if (when === "overdue") qs.set("overdue", "1");
  if (when === "today") {
    const a = new Date(); a.setHours(0, 0, 0, 0); const b = new Date(); b.setHours(23, 59, 59, 999);
    qs.set("dueFrom", a.toISOString()); qs.set("dueTo", b.toISOString());
  }
  if (when === "range") { if (range.from) qs.set("dueFrom", range.from); if (range.to) qs.set("dueTo", range.to); }
  const { data, reload, setData } = useData<Task[]>(`/api/tasks?${qs}`, 20000);
  const canEdit = canDo(me, "tasks", "edit");
  const now = Date.now();
  const userName = (id: string | null) => users?.find((u) => u.id === id)?.fullName ?? "—";

  async function toggle(t: Task) {
    const next = t.status === "open" ? "done" : "open";
    setData((data ?? []).filter((x) => x.id !== t.id));
    try { await api(`/api/tasks/${t.id}`, { method: "PATCH", body: { status: next } }); if (next === "done") toast("Виконано"); }
    catch (e) { toast((e as ApiError).message, true); }
    reload();
  }

  return (
    <div className="page">
      <div className="page-head">
        <h1>Задачі</h1>
        <div className="spacer" />
        {canExtra(me, "task_templates") && <button className="btn" onClick={() => setTplOpen(true)}>Шаблони задач</button>}
        {canDo(me, "tasks", "create") && <button className="btn btn-primary" onClick={() => setAdding(true)}><Icon name="plus" size={18} /> Задача</button>}
      </div>
      {/* Запис 52: фільтри задач - окремою панеллю з підписами, а не одним рядком кнопок */}
      <div className="card task-toolbar">
        <div className="tb-group">
          <span className="tb-label">Чиї</span>
          <div className="seg">
            <button className={who === "mine" ? "on" : ""} onClick={() => setWho("mine")}>Мої</button>
            {me.permissions.scope !== "own" && <button className={who === "all" ? "on" : ""} onClick={() => setWho("all")}>Усі</button>}
          </div>
          {me.permissions.scope !== "own" && (
            <select className="select tb-select" value={who === "mine" || who === "all" ? "" : who} onChange={(e) => setWho(e.target.value || "all")} aria-label="Менеджер">
              <option value="">Менеджер…</option>
              {users?.map((u) => <option key={u.id} value={u.id}>{u.fullName}</option>)}
            </select>
          )}
        </div>
        <div className="tb-group">
          <span className="tb-label">Стан</span>
          <div className="seg">
            <button className={status === "open" ? "on" : ""} onClick={() => setStatus("open")}>Відкриті</button>
            <button className={status === "done" ? "on" : ""} onClick={() => setStatus("done")}>Виконані</button>
          </div>
        </div>
        <div className="tb-group">
          <span className="tb-label">Термін</span>
          <div className="seg">
            {(["any", "today", "overdue", "range"] as When[]).map((w) => (
              <button key={w} className={when === w ? "on" : ""} onClick={() => setWhen(w)}>
                {w === "any" ? "Будь-коли" : w === "today" ? "Сьогодні" : w === "overdue" ? "Прострочені" : "Період"}
              </button>
            ))}
          </div>
          {when === "range" && <DateRange from={range.from} to={range.to} onChange={(from, to) => setRange({ from, to })} />}
        </div>
      </div>
      {!data ? <div className="muted">Завантаження…</div> : data.length === 0 ? <Empty>{status === "open" ? "Відкритих задач немає" : "Ще нічого не виконано"}</Empty> : (
        <div className="card" style={{ padding: 0 }}>
          {data.map((t) => {
            const overdue = t.status === "open" && t.dueAt && new Date(t.dueAt).getTime() < now;
            return (
              <div key={t.id} className="task-row">
                <button className={`check ${t.status === "done" ? "on" : ""}`} disabled={!canEdit} onClick={() => toggle(t)} aria-label="Виконано">
                  {t.status === "done" && <Icon name="check" size={14} stroke={3} />}
                </button>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 600 }}>{t.title}{t.clientName && <> · <a className="link-accent" href={`/clients/${t.clientId}`} onClick={(e) => { e.preventDefault(); tabs.open(t.clientId!, t.clientName!, t.dealId ? { deal: t.dealId } : undefined); }}>{t.clientName}</a></>}</div>
                  {t.description && <div className="small muted">{t.description}</div>}
                </div>
                <span className="pill">{KIND[t.kind] ?? t.kind}</span>
                {who !== "mine" && <span className="small muted" style={{ width: 140 }}>{userName(t.assigneeUserId)}</span>}
                <span className="small" style={{ width: 130, textAlign: "right", color: overdue ? "var(--error)" : "var(--muted)", fontWeight: overdue ? 600 : 400 }}>
                  {t.status === "done" ? (t.completedAt ? dateTime(t.completedAt) : "") : t.dueAt ? dateTime(t.dueAt) : "без терміну"}
                </span>
              </div>
            );
          })}
        </div>
      )}
      {tplOpen && <TemplatesModal onClose={() => setTplOpen(false)} />}
      {adding && <NewTaskModal users={users ?? []} myId={me.id} onClose={() => setAdding(false)} onDone={() => { setAdding(false); reload(); }} />}
    </div>
  );
}

function NewTaskModal({ users, myId, onClose, onDone }: { users: UserLite[]; myId: string; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ title: "", description: "", dueAt: "", assigneeUserId: myId });
  const [busy, setBusy] = useState(false);
  const { data: templates } = useData<TaskTemplate[]>("/api/task-templates");
  function applyTpl(id: string) {
    const t = templates?.find((x) => x.id === id);
    if (!t) return;
    setF({ ...f, title: t.title, dueAt: t.dueInMinutes != null ? toLocalInput(new Date(Date.now() + t.dueInMinutes * 60000)) : f.dueAt });
  }
  async function save() {
    if (!f.title.trim()) return toast("Вкажіть, що зробити", true);
    setBusy(true);
    try {
      await api("/api/tasks", { body: { title: f.title.trim(), description: f.description || null, dueAt: f.dueAt ? new Date(f.dueAt).toISOString() : null, assigneeUserId: f.assigneeUserId || null } });
      toast("Задачу створено"); onDone();
    } catch (e) { toast((e as ApiError).message, true); setBusy(false); }
  }
  return (
    <Modal title="Нова задача" onClose={onClose} footer={<><button className="btn btn-ghost" onClick={onClose}>Скасувати</button><button className="btn btn-primary" disabled={busy} onClick={save}>Створити</button></>}>
      {templates && templates.length > 0 && <div className="field"><label className="label">Шаблон</label>
        <select className="select" defaultValue="" onChange={(e) => applyTpl(e.target.value)}>
          <option value="">Своя задача</option>
          {templates.map((t) => <option key={t.id} value={t.id}>{t.title}{t.dueInMinutes != null ? ` · ${dueLabel(t.dueInMinutes)}` : ""}</option>)}
        </select></div>}
      <div className="field"><label className="label">Що зробити</label><input className="input" autoFocus value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></div>
      <div className="field"><label className="label">Деталі</label><textarea className="textarea" rows={3} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></div>
      <div className="grid-2" style={{ gap: 10 }}>
        <div className="field"><label className="label">Термін</label><input className="input" type="datetime-local" value={f.dueAt} onChange={(e) => setF({ ...f, dueAt: e.target.value })} /></div>
        <div className="field"><label className="label">Виконавець</label>
          <select className="select" value={f.assigneeUserId} onChange={(e) => setF({ ...f, assigneeUserId: e.target.value })}>
            {users.map((u) => <option key={u.id} value={u.id}>{u.fullName}</option>)}
          </select>
        </div>
      </div>
    </Modal>
  );
}

function toLocalInput(d: Date) {
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

const UNITS = [{ v: 1, label: "хв" }, { v: 60, label: "год" }, { v: 1440, label: "дн" }];
function dueLabel(m: number) {
  if (m === 0) return "одразу";
  const u = [...UNITS].reverse().find((x) => m % x.v === 0)!;
  return `через ${m / u.v} ${u.label}`;
}

/** Шаблони задач (запис 10): назва і термін «через N». Змінює адміністратор або той, кому дано право «Шаблони задач» */
function TemplatesModal({ onClose }: { onClose: () => void }) {
  const { data } = useData<TaskTemplate[]>("/api/task-templates");
  const [rows, setRows] = useState<{ id: string | null; title: string; n: string; unit: number }[] | null>(null);
  const [busy, setBusy] = useState(false);
  const list = rows ?? (data ?? []).map((t) => {
    const m = t.dueInMinutes;
    const u = m == null ? 1440 : [...UNITS].reverse().find((x) => m % x.v === 0)!.v;
    return { id: t.id, title: t.title, n: m == null ? "" : String(m / u), unit: u };
  });
  const set = (i: number, p: Partial<(typeof list)[number]>) => setRows(list.map((r, j) => (j === i ? { ...r, ...p } : r)));
  async function save() {
    setBusy(true);
    try {
      await api("/api/task-templates", { method: "PUT", body: { items: list.filter((r) => r.title.trim()).map((r) => ({ id: r.id, title: r.title.trim(), dueInMinutes: r.n === "" ? null : Math.round(Number(r.n) * r.unit) })) } });
      invalidateRef("/api/task-templates"); toast("Шаблони збережено"); onClose();
    } catch (e) { toast((e as ApiError).message, true); setBusy(false); }
  }
  return (
    <Modal title="Шаблони задач" onClose={onClose} wide
      footer={<><button className="btn btn-ghost" onClick={onClose}>Скасувати</button><button className="btn btn-primary" disabled={busy || !data} onClick={save}>Зберегти</button></>}>
      {!data ? <div className="muted">Завантаження…</div> : (
        <>
          <div className="tpl-row tpl-head small muted"><span>Назва задачі</span><span>Термін після створення</span><span /></div>
          {list.map((r, i) => (
            <div key={r.id ?? `new-${i}`} className="tpl-row">
              <input className="input" value={r.title} placeholder="Назва задачі" onChange={(e) => set(i, { title: e.target.value })} />
              <div className="tpl-due">
                <span className="small muted">через</span>
                <input className="input" inputMode="numeric" value={r.n} placeholder="—" onChange={(e) => set(i, { n: e.target.value.replace(/[^0-9.]/g, "") })} />
                <select className="select" value={r.unit} onChange={(e) => set(i, { unit: Number(e.target.value) })}>
                  {UNITS.map((u) => <option key={u.v} value={u.v}>{u.label}</option>)}
                </select>
              </div>
              <button className="icon-btn" aria-label="Прибрати шаблон" onClick={() => setRows(list.filter((_, j) => j !== i))}><Icon name="trash" size={16} /></button>
            </div>
          ))}
          <button className="btn btn-sm" onClick={() => setRows([...list, { id: null, title: "", n: "1", unit: 1440 }])}><Icon name="plus" size={16} /> Шаблон</button>
          <div className="small muted" style={{ marginTop: 10 }}>Порожній термін - задача без дедлайну. Шаблони видно в полі «Задача» в переписці і при створенні задачі.</div>
        </>
      )}
    </Modal>
  );
}
