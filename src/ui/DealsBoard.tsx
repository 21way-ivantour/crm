"use client";
import { useEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent as RMouseEvent } from "react";
import { api, ApiError } from "./api";
import { Avatar, Empty, Icon, Modal, SourcePill, toast } from "./components";
import { LostReasonModal } from "./ClientDealPanel";
import { ActivitySelect, FilterButton, fq, type Filter } from "./FilterPanel";
import { PipelineSettingsModal, NewPipelineModal } from "./PipelineSettings";
import { dateTime, eur, timeShort } from "./format";
import { canDo, canExtra, isAdmin, useMe, useTabs } from "./Shell";
import type { Deal, Pipeline, UserLite } from "./types";
import { invalidateRef, useData, useRef0, useStored } from "./useData";

type Row = { deal: Deal & { closedAt: string | null }; clientName: string; clientAvatar?: string | null; lastText?: string | null; lastDir?: "in" | "out" | null };
const CLOSED_DAYS = 30;
const EDGE = 110; // зона біля краю, де дошка сама прокручується під час перетягування
const MAX_SPEED = 26;

/** Воронка угод: колонки-етапи, перетягування картки змінює етап, дошку можна тягнути рукою */
/** Колонка дошки: спершу нові/без місця (за активністю), далі - як менеджер розставив (запис 85) */
function sortColumn(items: Row[]) {
  return [...items].sort((a, b) => {
    const pa = a.deal.boardPosition ?? null, pb = b.deal.boardPosition ?? null;
    if (pa == null && pb == null) return new Date(b.deal.lastActivityAt).getTime() - new Date(a.deal.lastActivityAt).getTime();
    if (pa == null) return -1;
    if (pb == null) return 1;
    return pa - pb;
  });
}

export function DealsBoard() {
  const me = useMe();
  const tabs = useTabs();
  const { data: pipelines, reload: reloadPipes } = useData<Pipeline[]>("/api/pipelines");
  const users = useRef0<UserLite[]>("/api/users");
  const [pipe, setPipe] = useStored("crm.deals.pipe", "main");
  const [filter, setFilter] = useStored<Filter>("crm.deals.filter", {});
  const [q, setQ] = useStored("crm.deals.q", "");
  const [term, setTerm] = useState("");
  useEffect(() => { const t = setTimeout(() => setTerm(q), 300); return () => clearTimeout(t); }, [q]);
  // Швидкі фільтри, що переїхали з «Чатів» (запис 26)
  const [quick, setQuick] = useStored<{ mine?: boolean; unread?: boolean; waiting?: boolean }>("crm.deals.quick", {});
  const fullFilter: Filter = {
    ...filter, q: term || undefined,
    ...(quick.mine ? { responsibleUserIds: [me.id] } : {}), ...(quick.unread ? { unreadOnly: true } : {}), ...(quick.waiting ? { waitingOnly: true } : {}),
  };
  const { data: page, reload, setData: setPage } = useData<{ rows: Row[]; stamp: string }>(`/api/deals?board=1&pipeline=${pipe}&limit=3000&f=${fq(fullFilter)}`, 5000, { stamped: true });
  const data = page?.rows ?? null;
  const setData = (rows: Row[] | null) => setPage(rows ? { rows, stamp: "" } : null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  // Куди впаде картка всередині колонки: перед цією угодою (null - в кінець) - запис 85
  const [dropBefore, setDropBefore] = useState<{ stageId: string; id: string | null } | null>(null);
  const [lost, setLost] = useState<{ row: Row; stageId: string } | null>(null);
  const [settings, setSettings] = useState(false);
  const [newPipe, setNewPipe] = useState(false);
  const [trash, setTrash] = useState(false);
  const p = pipelines?.find((x) => x.code === pipe) ?? pipelines?.[0];
  const canEdit = canDo(me, "deals", "edit");
  const canSetup = canExtra(me, "pipelines_setup");
  useEffect(() => { if (pipelines && !pipelines.some((x) => x.code === pipe) && pipelines[0]) setPipe(pipelines[0].code); }, [pipelines, pipe]);

  const rows = useMemo(() => {
    const since = Date.now() - CLOSED_DAYS * 86400000;
    const hasStatusFilter = (filter.status?.length ?? 0) > 0 || !!filter.createdFrom;
    return (data ?? []).filter((r) => hasStatusFilter || r.deal.status === "open" || new Date(r.deal.closedAt ?? r.deal.lastActivityAt).getTime() > since);
  }, [data, filter]);

  // ---------- Рука: тягнемо дошку за порожнє місце (запис 21) ----------
  const board = useRef<HTMLDivElement>(null);
  const [grabbing, setGrabbing] = useState(false);
  function onMouseDown(e: RMouseEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    const t = e.target as HTMLElement;
    if (t.closest(".deal, button, a, input, select, textarea")) return;
    const el = board.current;
    if (!el) return;
    const col = t.closest(".col-body") as HTMLElement | null;
    const sx = e.clientX, sy = e.clientY, sl = el.scrollLeft, st = col?.scrollTop ?? 0;
    let moved = false;
    const move = (ev: MouseEvent) => {
      if (!moved && Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) > 4) { moved = true; setGrabbing(true); }
      if (!moved) return;
      el.scrollLeft = sl - (ev.clientX - sx);
      if (col) col.scrollTop = st - (ev.clientY - sy);
      ev.preventDefault();
    };
    const up = () => { window.removeEventListener("mousemove", move); window.removeEventListener("mouseup", up); setGrabbing(false); };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  // ---------- Автопрокрутка під час перетягування угоди до краю ----------
  const speed = useRef({ x: 0, y: 0, col: null as HTMLElement | null });
  const raf = useRef<number | null>(null);
  useEffect(() => {
    if (!dragId) return;
    const tick = () => {
      const s = speed.current;
      if (board.current && s.x) board.current.scrollLeft += s.x;
      if (s.col && s.y) s.col.scrollTop += s.y;
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
    return () => { if (raf.current) cancelAnimationFrame(raf.current); speed.current = { x: 0, y: 0, col: null }; };
  }, [dragId]);
  const edgeSpeed = (pos: number, start: number, end: number) => {
    if (pos < start + EDGE) return -MAX_SPEED * Math.min(1, (start + EDGE - pos) / EDGE);
    if (pos > end - EDGE) return MAX_SPEED * Math.min(1, (pos - (end - EDGE)) / EDGE);
    return 0;
  };
  function onBoardDragOver(e: DragEvent<HTMLDivElement>) {
    if (!dragId || !board.current) return;
    const r = board.current.getBoundingClientRect();
    speed.current.x = edgeSpeed(e.clientX, r.left, r.right);
    const col = (e.target as HTMLElement).closest(".col-body") as HTMLElement | null;
    if (col) {
      const cr = col.getBoundingClientRect();
      speed.current.col = col;
      speed.current.y = edgeSpeed(e.clientY, cr.top, cr.bottom) / 1.5;
    } else speed.current.y = 0;
  }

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

  /** Кинули картку в колонку: зміна етапу (якщо інший) і місце в колонці */
  async function drop(row: Row, stageId: string, column: Row[], beforeId: string | null) {
    const ids = column.map((x) => x.deal.id).filter((id) => id !== row.deal.id);
    const at = beforeId ? ids.indexOf(beforeId) : -1;
    ids.splice(at < 0 ? ids.length : at, 0, row.deal.id);
    const sameStage = row.deal.stageId === stageId;
    if (!sameStage) {
      const st = p?.stages.find((x) => x.id === stageId);
      // Етап «Втрачено» потребує причини - там порядок не важливий
      if (st?.kind === "lost") return move(row, stageId);
      await move(row, stageId);
    }
    const pos = new Map(ids.map((id, i) => [id, i + 1]));
    setData((data ?? []).map((r) => (pos.has(r.deal.id) ? { ...r, deal: { ...r.deal, stageId, boardPosition: pos.get(r.deal.id)! } } : r)));
    try { await api("/api/deals/order", { body: { stageId, ids } }); reload(); }
    catch (e) { toast((e as ApiError).message, true); reload(); }
  }

  function onPipelinesChanged(code?: string) {
    invalidateRef("/api/pipelines");
    reloadPipes();
    if (code) setPipe(code);
    reload();
  }

  return (
    <div className="page" style={{ paddingBottom: 0, display: "flex", flexDirection: "column" }}>
      <div className="page-head deals-head" style={{ marginBottom: 16 }}>
        <h1>Угоди</h1>
        <div className="chips pipe-chips">
          {pipelines?.map((x) => <button key={x.code} className={`chip ${p?.code === x.code ? "active" : ""}`} onClick={() => { setPipe(x.code); setFilter({ ...filter, stageIds: undefined }); }}>{x.name}</button>)}
          {canSetup && <button className="chip" onClick={() => setNewPipe(true)} title="Створити нову воронку"><Icon name="plus" size={14} /></button>}
        </div>
        <span className="spacer" />
        <ActivitySelect compact value={filter.activity} onChange={(v) => setFilter({ ...filter, activity: v })} />
        <FilterButton value={filter} onChange={setFilter} pipelineCode={p?.code}
          search={{ value: q, onChange: setQ, placeholder: "Пошук: імʼя, телефон, @нік" }}
          quick={<>
            <button className={`chip ${quick.mine ? "active" : ""}`} onClick={() => setQuick({ ...quick, mine: !quick.mine })}>Мої</button>
            <button className={`chip ${quick.unread ? "active" : ""}`} onClick={() => setQuick({ ...quick, unread: !quick.unread })}>Непрочитані</button>
            <button className={`chip ${quick.waiting ? "active" : ""}`} onClick={() => setQuick({ ...quick, waiting: !quick.waiting })}>Чекають відповіді</button>
          </>}
          footerExtra={isAdmin(me) ? <button className="btn btn-ghost" onClick={() => setTrash(true)}><Icon name="trash" size={14} /> Видалені угоди</button> : null}
          fields={["responsible", "stages", "source", "direction", "tags", "status", "created", "messages", "utm", "platforms", "unread"]} />
        {canSetup && p && <button className="icon-btn" title="Налаштування воронки" aria-label="Налаштування воронки" onClick={() => setSettings(true)}><Icon name="gear" size={18} /></button>}
      </div>
      {!p ? <Empty>Завантаження…</Empty> : (
        <div ref={board} className={`board ${grabbing ? "grabbing" : ""}`} onMouseDown={onMouseDown} onDragOver={onBoardDragOver}
          style={{ flex: 1, height: "auto", minHeight: 0 }}>
          {p.stages.map((s) => {
            const items = sortColumn(rows.filter((r) => r.deal.stageId === s.id));
            // Сума - лише для угод з авансом (запис 82)
            const sum = items.reduce((a, r) => a + (r.deal.advancePaidAt ? Number(r.deal.amountEur ?? 0) : 0), 0);
            return (
              <div key={s.id} className={`col ${over === s.id ? "drop" : ""}`}
                onDragOver={(e) => {
                  if (!canEdit || !dragId) return;
                  e.preventDefault(); setOver(s.id);
                  if (!(e.target as HTMLElement).closest(".deal") && (dropBefore?.stageId !== s.id || dropBefore.id !== null)) setDropBefore({ stageId: s.id, id: null });
                }}
                onDragLeave={(e) => { if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setOver(null); }}
                onDrop={(e) => {
                  e.preventDefault(); setOver(null);
                  const r = rows.find((x) => x.deal.id === dragId);
                  const before = dropBefore?.stageId === s.id ? dropBefore.id : null;
                  setDropBefore(null); setDragId(null);
                  if (r) drop(r, s.id, items, before);
                }}>
                <div className="col-head" style={{ borderTop: `3px solid ${s.color ?? "var(--hairline)"}`, borderRadius: "var(--r-md) var(--r-md) 0 0" }}>
                  <span className="dot" style={{ background: s.color ?? "var(--muted)" }} />
                  <span className="ellipsis" style={{ flex: 1 }}>{s.name}</span>
                  <span className="small muted">{items.length}</span>
                </div>
                {sum > 0 && <div className="small muted" style={{ padding: "0 14px 8px" }}>{eur(sum)}</div>}
                <div className="col-body">
                  {items.map((r) => (
                    <div key={r.deal.id} className={`deal ${dragId === r.deal.id ? "dragging" : ""} ${dropBefore?.stageId === s.id && dropBefore.id === r.deal.id && dragId !== r.deal.id ? "drop-before" : ""}`} draggable={canEdit}
                      onDragStart={(e) => { e.dataTransfer.setData("text/plain", r.deal.id); e.dataTransfer.effectAllowed = "move"; setDragId(r.deal.id); }}
                      onDragEnd={() => { setDragId(null); setOver(null); setDropBefore(null); }}
                      onDragOver={(e) => {
                        if (!canEdit || !dragId || dragId === r.deal.id) return;
                        const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                        const after = e.clientY > rect.top + rect.height / 2;
                        const idx = items.findIndex((x) => x.deal.id === r.deal.id);
                        const id = after ? items[idx + 1]?.deal.id ?? null : r.deal.id;
                        if (dropBefore?.stageId !== s.id || dropBefore.id !== id) setDropBefore({ stageId: s.id, id });
                      }}
                      onClick={() => tabs.open(r.deal.clientId, r.clientName, { deal: r.deal.id })}>
                      <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                        <Avatar name={r.clientName} src={r.clientAvatar} size="sm" />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div className="deal-title ellipsis">{r.clientName}</div>
                          <div className="small muted ellipsis">{r.deal.title.split(" · ").slice(1).join(" · ") || r.deal.title}</div>
                        </div>
                        {r.deal.unreadCount > 0 && <span className="unread">{r.deal.unreadCount}</span>}
                      </div>
                      {r.lastText && <div className={`deal-last ${r.lastDir === "in" ? "waiting" : ""}`} title={r.lastDir === "in" ? "Останнє повідомлення від клієнта" : "Останнє повідомлення від нас"}>{r.lastDir === "out" ? "Ви: " : ""}{r.lastText}</div>}
                      <div className="deal-foot">
                        <SourcePill type={r.deal.inquiryType} />
                        {r.deal.amountEur && r.deal.advancePaidAt && <span className="small" style={{ fontWeight: 600 }}>{eur(r.deal.amountEur)}</span>}
                        <span className="small muted" style={{ marginLeft: "auto" }}>{timeShort(r.deal.lastActivityAt)}</span>
                        {r.deal.responsibleUserId && <Avatar name={users?.find((u) => u.id === r.deal.responsibleUserId)?.fullName} size="sm" />}
                      </div>
                    </div>
                  ))}
                  {dragId && over === s.id && dropBefore?.stageId === s.id && dropBefore.id === null && items.length > 0 && <div className="drop-end" />}
                </div>
              </div>
            );
          })}
        </div>
      )}
      {lost && <LostReasonModal onClose={() => setLost(null)} onSave={(reason) => { const l = lost; setLost(null); move(l.row, l.stageId, reason); }} />}
      {settings && p && <PipelineSettingsModal pipeline={p} onClose={() => setSettings(false)} onSaved={(code) => { setSettings(false); onPipelinesChanged(code); }} />}
      {newPipe && <NewPipelineModal pipelines={pipelines ?? []} onClose={() => setNewPipe(false)} onCreated={(code) => { setNewPipe(false); onPipelinesChanged(code); }} />}
      {trash && <DeletedDealsModal onClose={() => { setTrash(false); reload(); }} />}
    </div>
  );
}

/** Підтвердження видалення з причиною (рішення 11) */
export function DeleteDealModal({ dealId, title, onClose, onDone }: { dealId: string; title: string; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const REASONS = ["Дубль", "Спам / не клієнт", "Помилково створена", "Тестова"];
  async function go() {
    setBusy(true);
    try { await api(`/api/deals/${dealId}/delete`, { body: { reason: reason.trim() } }); toast("Угоду видалено. Адміністратор може її відновити"); onDone(); }
    catch (e) { toast((e as ApiError).message, true); setBusy(false); }
  }
  return (
    <Modal title="Видалити угоду?" onClose={onClose} footer={<><button className="btn btn-ghost" onClick={onClose}>Скасувати</button><button className="btn btn-danger" disabled={busy || reason.trim().length < 2} onClick={go}>Видалити</button></>}>
      <p style={{ marginTop: 0 }}><b>{title}</b></p>
      <p className="muted small">Угода зникне з воронки, списків і аналітики. Клієнт і переписка лишаються. Якщо клієнт напише знову - створиться нова угода.</p>
      <div className="chips" style={{ marginBottom: 10 }}>{REASONS.map((r) => <button key={r} className={`chip ${reason === r ? "active" : ""}`} onClick={() => setReason(r)}>{r}</button>)}</div>
      <input className="input" placeholder="Причина видалення" value={reason} onChange={(e) => setReason(e.target.value)} />
    </Modal>
  );
}

type DeletedRow = { deal: Deal & { deleteReason: string | null; deletedAt: string }; clientName: string; pipelineName: string };
function DeletedDealsModal({ onClose }: { onClose: () => void }) {
  const { data, reload } = useData<DeletedRow[]>("/api/deals/deleted");
  async function restore(id: string) {
    try { await api(`/api/deals/${id}/restore`, { body: {} }); toast("Угоду відновлено"); reload(); }
    catch (e) { toast((e as ApiError).message, true); }
  }
  return (
    <Modal wide title="Видалені угоди" onClose={onClose}>
      {!data ? <div className="muted">Завантаження…</div> : data.length === 0 ? <Empty>Видалених угод немає</Empty> : (
        <table className="table">
          <thead><tr><th>Клієнт</th><th>Воронка</th><th>Причина</th><th>Видалено</th><th /></tr></thead>
          <tbody>{data.map((r) => (
            <tr key={r.deal.id}>
              <td><b>{r.clientName}</b><div className="small muted">{r.deal.title}</div></td>
              <td>{r.pipelineName}</td><td className="small">{r.deal.deleteReason ?? "—"}</td><td className="small muted">{dateTime(r.deal.deletedAt)}</td>
              <td><button className="btn btn-sm" onClick={() => restore(r.deal.id)}>Відновити</button></td>
            </tr>
          ))}</tbody>
        </table>
      )}
    </Modal>
  );
}
