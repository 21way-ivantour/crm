"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, ApiError } from "./api";
import { Avatar, Empty, Icon, Modal, toast } from "./components";
import { dateTime } from "./format";
import { canDo, useMe } from "./Shell";
import type { Client, Duplicate, UserLite } from "./types";
import { useData, useRef0 } from "./useData";

/** Список клієнтів з пошуком (імʼя, телефон, email, @нік) і підказки дублів */
export function ClientsList() {
  const me = useMe();
  const router = useRouter();
  const users = useRef0<UserLite[]>("/api/users");
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  const [adding, setAdding] = useState(false);
  useEffect(() => { const t = setTimeout(() => setTerm(q), 300); return () => clearTimeout(t); }, [q]);
  const { data } = useData<Client[]>(`/api/clients?limit=200&q=${encodeURIComponent(term)}`);
  const canMerge = canDo(me, "clients", "edit");
  const { data: dups, reload: reloadDups } = useData<Duplicate[]>(canMerge ? "/api/duplicates" : null);
  const userName = (id: string | null) => users?.find((u) => u.id === id)?.fullName ?? "—";

  return (
    <div className="page">
      <div className="page-head">
        <h1>Клієнти</h1>
        <div className="spacer" />
        <label className="search">
          <Icon name="search" size={18} />
          <input placeholder="Імʼя, телефон, email або @нік" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        {canDo(me, "clients", "create") && <button className="btn btn-primary" onClick={() => setAdding(true)}><Icon name="plus" size={18} /> Новий клієнт</button>}
      </div>

      {canMerge && dups && dups.length > 0 && (
        <div className="card" style={{ marginBottom: 20 }}>
          <h3 style={{ marginBottom: 8 }}>Можливі дублі · {dups.length}</h3>
          <div className="small muted" style={{ marginBottom: 12 }}>Одна людина могла написати з різних месенджерів. Перевірте й обʼєднайте картки або приберіть підказку.</div>
          {dups.slice(0, 5).map((d) => <DupRow key={d.id} d={d} onDone={reloadDups} />)}
        </div>
      )}

      {!data ? <div className="muted">Завантаження…</div> : data.length === 0 ? <Empty>Нікого не знайдено</Empty> : (
        <table className="table">
          <thead><tr><th>Клієнт</th><th>Телефон</th><th>Email</th><th>Відповідальний</th><th>Остання активність</th></tr></thead>
          <tbody>
            {data.map((c) => (
              <tr key={c.id} className="clickable" onClick={() => router.push(`/clients/${c.id}`)}>
                <td><span style={{ display: "flex", gap: 10, alignItems: "center" }}><Avatar name={c.displayName} size="sm" /><b>{c.displayName}</b></span></td>
                <td>{c.primaryPhone ?? <span className="muted">—</span>}</td>
                <td className="ellipsis" style={{ maxWidth: 220 }}>{c.primaryEmail ?? <span className="muted">—</span>}</td>
                <td>{userName(c.responsibleUserId)}</td>
                <td className="muted">{c.lastActivityAt ? dateTime(c.lastActivityAt) : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {adding && <NewClientModal onClose={() => setAdding(false)} onCreated={(id) => router.push(`/clients/${id}`)} />}
    </div>
  );
}

/** Рядок підказки дубля: обʼєднати в першу картку або прибрати */
export function DupRow({ d, onDone }: { d: Duplicate; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  async function merge() {
    if (!confirm(`Обʼєднати «${d.nameB}» у картку «${d.nameA}»? Скасувати можна на сторінці клієнта.`)) return;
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
      <a href={`/clients/${d.clientA}`}><b>{d.nameA}</b></a>
      <Icon name="merge" size={16} />
      <a href={`/clients/${d.clientB}`}><b>{d.nameB}</b></a>
      <span className="small muted" style={{ flex: 1 }}>{d.reason}</span>
      <button className="btn btn-sm" disabled={busy} onClick={merge}>Обʼєднати</button>
      <button className="btn btn-sm btn-ghost" disabled={busy} onClick={dismiss}>Це різні люди</button>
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
