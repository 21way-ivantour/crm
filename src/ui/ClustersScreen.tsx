"use client";
import { useState } from "react";
import { api, ApiError } from "./api";
import { askConfirm, askText, Avatar, Empty, Icon, Modal, toast } from "./components";
import { CLUSTER_FIELDS } from "./ClientsList";
import { cleanFilter, FilterBody, fq, type Filter } from "./FilterPanel";
import { dateTime } from "./format";
import { canDo, useMe, useTabs } from "./Shell";
import type { Client } from "./types";
import { useData } from "./useData";

type Cluster = { id: string; name: string; filters: Filter; count: number; createdAt: string };

/** Кластери клієнтів (запис 14): збережені набори фільтрів, склад рахується наживо */
export function ClustersScreen() {
  const me = useMe();
  const { data, reload } = useData<Cluster[]>("/api/clusters");
  const [open, setOpen] = useState<Cluster | null>(null);
  const [edit, setEdit] = useState<Cluster | "new" | null>(null);
  const canEdit = canDo(me, "clients", "edit");

  async function remove(c: Cluster) {
    if (!(await askConfirm({ title: `Видалити кластер «${c.name}»?`, text: "Клієнти залишаться, зникне лише збережений набір фільтрів.", ok: "Видалити", danger: true }))) return;
    try { await api(`/api/clusters/${c.id}`, { method: "DELETE" }); toast("Кластер видалено"); if (open?.id === c.id) setOpen(null); reload(); }
    catch (e) { toast((e as ApiError).message, true); }
  }

  return (
    <div className="page">
      <div className="page-head">
        <h1>Кластери</h1>
        <div className="spacer" />
        {canEdit && <button className="btn btn-primary" onClick={() => setEdit("new")}><Icon name="plus" size={18} /> Новий кластер</button>}
      </div>
      <p className="small muted" style={{ marginTop: -12, marginBottom: 20 }}>Списки людей з усієї CRM - і лідів, і клієнтів - за етапами, напрямками, мітками, джерелами, датами й UTM. Склад оновлюється автоматично.</p>
      {!data ? <div className="muted">Завантаження…</div> : data.length === 0 ? <Empty>Кластерів ще немає. Створіть тут або збережіть фільтр у розділі «Клієнти».</Empty> : (
        <table className="table">
          <thead><tr><th>Назва</th><th>Людей</th><th>Створено</th><th /></tr></thead>
          <tbody>
            {data.map((c) => (
              <tr key={c.id} className="clickable" onClick={() => setOpen(c)}>
                <td><b>{c.name}</b></td>
                <td>{c.count}</td>
                <td className="muted">{dateTime(c.createdAt)}</td>
                <td style={{ textAlign: "right", whiteSpace: "nowrap" }} onClick={(e) => e.stopPropagation()}>
                  {canDo(me, "clients", "export") && <a className="btn btn-sm btn-ghost" href={`/api/clients/export?f=${fq(c.filters)}&cluster=${c.id}`} title="Вивантажити CSV"><Icon name="download" size={16} /></a>}
                  {canEdit && <button className="btn btn-sm btn-ghost" onClick={() => setEdit(c)} title="Змінити"><Icon name="gear" size={16} /></button>}
                  {canEdit && <button className="btn btn-sm btn-ghost" onClick={() => remove(c)} title="Видалити"><Icon name="trash" size={16} /></button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {open && <ClusterClients c={open} onClose={() => setOpen(null)} />}
      {edit && <ClusterEditor c={edit === "new" ? null : edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
    </div>
  );
}

function ClusterClients({ c, onClose }: { c: Cluster; onClose: () => void }) {
  const tabs = useTabs();
  const { data } = useData<Client[]>(`/api/clients?scope=cluster&limit=1000&f=${fq(c.filters)}`);
  return (
    <Modal title={`${c.name} · ${c.count}`} onClose={onClose} wide>
      {!data ? <div className="muted">Завантаження…</div> : data.length === 0 ? <Empty>Під умови зараз ніхто не підходить</Empty> : (
        <div style={{ maxHeight: "60vh", overflow: "auto" }}>
          {data.map((x) => (
            <div key={x.id} className="conv" onClick={() => { tabs.open(x.id, x.displayName); onClose(); }}>
              <Avatar name={x.displayName} size="sm" />
              <div className="conv-body"><div className="conv-name">{x.displayName}</div><div className="small muted">{x.primaryPhone ?? x.primaryEmail ?? ""}</div></div>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}

function ClusterEditor({ c, onClose, onSaved }: { c: Cluster | null; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(c?.name ?? "");
  const [f, setF] = useState<Filter>(c?.filters ?? {});
  const [busy, setBusy] = useState(false);
  const { data: preview } = useData<Client[]>(`/api/clients?scope=cluster&limit=1000&f=${fq(f)}`);
  async function save() {
    setBusy(true);
    try {
      const body = { name: name.trim(), filters: cleanFilter(f) };
      if (c) await api(`/api/clusters/${c.id}`, { method: "PATCH", body }); else await api("/api/clusters", { body });
      toast("Кластер збережено"); onSaved();
    } catch (e) { toast((e as ApiError).message, true); setBusy(false); }
  }
  return (
    <Modal title={c ? "Змінити кластер" : "Новий кластер"} onClose={onClose} wide
      footer={<><span className="small muted" style={{ marginRight: "auto" }}>Підходить: {preview ? (preview.length >= 1000 ? "1000+" : preview.length) : "…"}</span><button className="btn btn-ghost" onClick={onClose}>Скасувати</button><button className="btn btn-primary" disabled={busy || !name.trim()} onClick={save}>Зберегти</button></>}>
      <div className="field"><label className="label">Назва</label><input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Наприклад: Японія, тег «VIP»" /></div>
      <FilterBody value={f} onChange={setF} fields={CLUSTER_FIELDS} />
    </Modal>
  );
}
