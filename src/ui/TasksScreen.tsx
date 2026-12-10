"use client";
import { useState } from "react";
import Link from "next/link";
import { api, ApiError } from "./api";
import { Empty, Icon, Modal, toast } from "./components";
import { dateTime } from "./format";
import { canDo, useMe } from "./Shell";
import type { UserLite } from "./types";
import { useData, useRef0 } from "./useData";

type Task = {
  id: string; title: string; description: string | null; dueAt: string | null; assigneeUserId: string | null;
  clientId: string | null; clientName: string | null; dealId: string | null; status: "open" | "done" | "cancelled"; kind: string; completedAt: string | null;
};
const KIND: Record<string, string> = { reply: "Відповідь", birthday: "День народження", manual: "Вручну" };

/** Задачі: мої / усі, прострочені зверху, відмітка «виконано» одним кліком */
export function TasksScreen() {
  const me = useMe();
  const users = useRef0<UserLite[]>("/api/users");
  const [who, setWho] = useState<"mine" | "all">("mine");
  const [status, setStatus] = useState<"open" | "done">("open");
  const [adding, setAdding] = useState(false);
  const { data, reload, setData } = useData<Task[]>(`/api/tasks?status=${status}${who === "mine" ? "&mine=1" : ""}`, 20000);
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
        <div className="chips">
          <button className={`chip ${who === "mine" ? "active" : ""}`} onClick={() => setWho("mine")}>Мої</button>
          {me.permissions.scope !== "own" && <button className={`chip ${who === "all" ? "active" : ""}`} onClick={() => setWho("all")}>Усі</button>}
          <span style={{ width: 12 }} />
          <button className={`chip ${status === "open" ? "active" : ""}`} onClick={() => setStatus("open")}>Відкриті</button>
          <button className={`chip ${status === "done" ? "active" : ""}`} onClick={() => setStatus("done")}>Виконані</button>
        </div>
        <div className="spacer" />
        {canDo(me, "tasks", "create") && <button className="btn btn-primary" onClick={() => setAdding(true)}><Icon name="plus" size={18} /> Задача</button>}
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
                  <div style={{ fontWeight: 600 }}>{t.title}{t.clientName && <> · <Link href={`/clients/${t.clientId}`}>{t.clientName}</Link></>}</div>
                  {t.description && <div className="small muted">{t.description}</div>}
                </div>
                <span className="pill">{KIND[t.kind] ?? t.kind}</span>
                {who === "all" && <span className="small muted" style={{ width: 140 }}>{userName(t.assigneeUserId)}</span>}
                <span className="small" style={{ width: 130, textAlign: "right", color: overdue ? "var(--accent-active)" : "var(--muted)", fontWeight: overdue ? 600 : 400 }}>
                  {t.status === "done" ? (t.completedAt ? dateTime(t.completedAt) : "") : t.dueAt ? dateTime(t.dueAt) : "без терміну"}
                </span>
              </div>
            );
          })}
        </div>
      )}
      {adding && <NewTaskModal users={users ?? []} myId={me.id} onClose={() => setAdding(false)} onDone={() => { setAdding(false); reload(); }} />}
    </div>
  );
}

function NewTaskModal({ users, myId, onClose, onDone }: { users: UserLite[]; myId: string; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ title: "", description: "", dueAt: "", assigneeUserId: myId });
  const [busy, setBusy] = useState(false);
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
