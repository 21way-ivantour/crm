"use client";
import { useState } from "react";
import { api, ApiError } from "./api";
import { askConfirm, Avatar, Modal, toast } from "./components";
import type { Client } from "./types";
import { useData } from "./useData";

/** Обʼєднання двох карток тієї самої людини: пошук іншої картки і підтвердження */
export function MergeModal({ primary, onClose, onDone }: { primary: Client; onClose: () => void; onDone: () => void }) {
  const [q, setQ] = useState("");
  const { data } = useData<Client[]>(q.trim().length >= 2 ? `/api/clients?q=${encodeURIComponent(q.trim())}&limit=10` : null);
  async function merge(other: Client) {
    if (!(await askConfirm({ title: "Обʼєднати картки?", text: `Усе з картки «${other.displayName}» (переписка, угоди) переїде в «${primary.displayName}». Скасувати можна тут же.`, ok: "Обʼєднати" }))) return;
    try { await api(`/api/clients/${primary.id}/merge`, { body: { otherClientId: other.id, reason: "Вручну" } }); toast("Картки обʼєднано"); onDone(); }
    catch (e) { toast((e as ApiError).message, true); }
  }
  return (
    <Modal title={`Обʼєднати з «${primary.displayName}»`} onClose={onClose}>
      <input className="input" autoFocus placeholder="Імʼя, телефон або @нік іншої картки" value={q} onChange={(e) => setQ(e.target.value)} />
      <div style={{ marginTop: 12 }}>
        {data?.filter((x) => x.id !== primary.id).map((x) => (
          <div key={x.id} className="pick-row" onClick={() => merge(x)}>
            <Avatar name={x.displayName} size="sm" />
            <div className="pick-body"><div className="pick-name">{x.displayName}</div><div className="small muted">{x.primaryPhone ?? x.primaryEmail ?? ""}</div></div>
          </div>
        ))}
        {data && data.length === 0 && <div className="small muted">Нікого не знайдено</div>}
      </div>
    </Modal>
  );
}
