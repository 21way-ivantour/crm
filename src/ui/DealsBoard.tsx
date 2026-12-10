"use client";
import { useMemo, useState } from "react";
import { api, ApiError } from "./api";
import { Avatar, Empty, Icon, Modal, SourcePill, toast } from "./components";
import { ClientDealPanel, LostReasonModal } from "./ClientDealPanel";
import { eur, timeShort } from "./format";
import { INQUIRY } from "./labels";
import { canDo, useMe } from "./Shell";
import type { Deal, Pipeline, UserLite } from "./types";
import { useData, useRef0 } from "./useData";

type Row = { deal: Deal & { closedAt: string | null }; clientName: string };
const CLOSED_DAYS = 30;

/** Воронка угод: колонки-етапи, перетягування картки змінює етап */
export function DealsBoard() {
  const me = useMe();
  const pipelines = useRef0<Pipeline[]>("/api/pipelines");
  const users = useRef0<UserLite[]>("/api/users");
  const [pipe, setPipe] = useState("main");
  const [resp, setResp] = useState("");
  const [source, setSource] = useState("");
  const [q, setQ] = useState("");
  const { data, reload, setData } = useData<Row[]>(`/api/deals?pipeline=${pipe}&limit=500`, 10000);
  const [dragId, setDragId] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [open, setOpen] = useState<Row | null>(null);
  const [lost, setLost] = useState<{ row: Row; stageId: string } | null>(null);
  const p = pipelines?.find((x) => x.code === pipe);
  const canEdit = canDo(me, "deals", "edit");

  const rows = useMemo(() => {
    const term = q.trim().toLowerCase();
    const since = Date.now() - CLOSED_DAYS * 86400000;
    return (data ?? []).filter((r) =>
      (!resp || r.deal.responsibleUserId === resp) && (!source || r.deal.inquiryType === source) &&
      (!term || r.clientName.toLowerCase().includes(term) || r.deal.title.toLowerCase().includes(term)) &&
      (r.deal.status === "open" || new Date(r.deal.closedAt ?? r.deal.lastActivityAt).getTime() > since));
  }, [data, resp, source, q]);

  async function move(row: Row, stageId: string, lostReason?: string) {
    if (row.deal.stageId === stageId) return;
    const st = p?.stages.find((s) => s.id === stageId);
    if (st?.kind === "lost" && !lostReason) return setLost({ row, stageId });
    const prev = data;
    setData((data ?? []).map((r) => r.deal.id === row.deal.id ? { ...r, deal: { ...r.deal, stageId } } : r));
    try {
      await api(`/api/deals/${row.deal.id}/stage`, { body: { stageId, expectedStageId: row.deal.stageId, lostReason } });
      reload();
    } catch (e) {
      setData(prev);
      toast((e as ApiError).message, true);
    }
  }

  return (
    <div className="page" style={{ paddingBottom: 0 }}>
      <div className="page-head">
        <h1>Угоди</h1>
        <div className="chips">
          {pipelines?.map((x) => <button key={x.code} className={`chip ${pipe === x.code ? "active" : ""}`} onClick={() => setPipe(x.code)}>{x.name}</button>)}
        </div>
        <span className="spacer" />
        <div className="search" style={{ minWidth: 220, height: 40, boxShadow: "none" }}><Icon name="search" size={16} /><input placeholder="Пошук" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <select className="chip" value={resp} onChange={(e) => setResp(e.target.value)} aria-label="Відповідальний">
          <option value="">Усі менеджери</option>
          {users?.map((u) => <option key={u.id} value={u.id}>{u.fullName}</option>)}
        </select>
        <select className="chip" value={source} onChange={(e) => setSource(e.target.value)} aria-label="Джерело">
          <option value="">Усі джерела</option>
          {Object.entries(INQUIRY).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </div>
      {!p ? <Empty>Завантаження…</Empty> : (
        <div className="board">
          {p.stages.map((s) => {
            const items = rows.filter((r) => r.deal.stageId === s.id);
            const sum = items.reduce((a, r) => a + Number(r.deal.amountEur ?? 0), 0);
            return (
              <div key={s.id} className={`col ${over === s.id ? "drop" : ""}`}
                onDragOver={(e) => { if (canEdit && dragId) { e.preventDefault(); setOver(s.id); } }}
                onDragLeave={() => setOver(null)}
                onDrop={(e) => { e.preventDefault(); setOver(null); const r = rows.find((x) => x.deal.id === dragId); if (r) move(r, s.id); setDragId(null); }}>
                <div className="col-head">
                  <span className="dot" style={{ background: s.color ?? "var(--muted)" }} />
                  <span className="ellipsis" style={{ flex: 1 }}>{s.name}</span>
                  <span className="small muted">{items.length}</span>
                </div>
                {sum > 0 && <div className="small muted" style={{ padding: "0 14px 8px" }}>{eur(sum)}</div>}
                <div className="col-body">
                  {items.map((r) => (
                    <div key={r.deal.id} className="deal" draggable={canEdit} onDragStart={() => setDragId(r.deal.id)} onDragEnd={() => setDragId(null)} onClick={() => setOpen(r)}>
                      <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div className="deal-title ellipsis">{r.clientName}</div>
                          <div className="small muted ellipsis">{r.deal.title.split(" · ").slice(1).join(" · ") || r.deal.title}</div>
                        </div>
                        {r.deal.unreadCount > 0 && <span className="unread">{r.deal.unreadCount}</span>}
                      </div>
                      <div className="deal-foot">
                        <SourcePill type={r.deal.inquiryType} />
                        {r.deal.amountEur && <span className="small" style={{ fontWeight: 600 }}>{eur(r.deal.amountEur)}</span>}
                        <span className="small muted" style={{ marginLeft: "auto" }}>{timeShort(r.deal.lastActivityAt)}</span>
                        {r.deal.responsibleUserId && <Avatar name={users?.find((u) => u.id === r.deal.responsibleUserId)?.fullName} size="sm" />}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}
      {open && (
        <Modal title="Угода" onClose={() => { setOpen(null); reload(); }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <ClientDealPanel clientId={open.deal.clientId} focusDealId={open.deal.id} onChanged={reload} />
            <a className="btn" href={`/clients/${open.deal.clientId}`}>Відкрити картку клієнта і переписку</a>
          </div>
        </Modal>
      )}
      {lost && <LostReasonModal onClose={() => setLost(null)} onSave={(reason) => { const l = lost; setLost(null); move(l.row, l.stageId, reason); }} />}
    </div>
  );
}
