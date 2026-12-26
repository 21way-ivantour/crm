"use client";
import { useEffect, useRef, useState, type DragEvent, type MouseEvent as RMouseEvent } from "react";
import { api, ApiError } from "./api";
import { Avatar, Empty, Icon, Modal, SourcePill, toast } from "./components";
import { LostReasonModal } from "./ClientDealPanel";
import { cleanFilter, FilterButton, fq, type Filter } from "./FilterPanel";
import { PipelineSettingsModal, NewPipelineModal } from "./PipelineSettings";
import { dateTime, eur, num, timeShort, daysWord } from "./format";
import { canDo, canExtra, isAdmin, useMe, useTabs } from "./Shell";
import { StarButton } from "./Stars";
import type { Deal, Pipeline, UserLite } from "./types";
import { invalidateRef, useData, useRef0, useStored } from "./useData";

type Card = {
  id: string; stageId: string; clientId: string; clientName: string; clientAvatar: string | null; direction: string | null; title: string;
  inquiryType: string | null; amountEur: string | null; advancePaidAt: string | null; lastActivityAt: string; unreadCount: number;
  responsibleUserId: string | null; lastText: string | null; lastDir: "in" | "out" | null;
  askedAt: string | null; starred: boolean;
  start: string | null; end: string | null; price: number | null; paid: number | null; due: string | null;
};
type Column = { stageId: string; total: number; sum: number; cards: Card[] };
type Board = { columns: Column[]; stamp: string };
/** Скільки карток колонка завантажує одразу і додає під час прокрутки */
const PAGE = 50;
const EDGE = 110; // зона біля краю, де дошка сама прокручується під час перетягування
const MAX_SPEED = 26;

const dm = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}`;
const daysLeft = (d: string) => Math.round((Date.parse(`${d}T00:00:00Z`) - Date.parse(`${new Date().toLocaleDateString("sv-SE")}T00:00:00Z`)) / 86400_000);

/** Картка в «Продукті» (запис 151): скільки до вильоту, що сплачено, що лишилось і до якого числа */
function TripLines({ r }: { r: Card }) {
  const days = r.start ? daysLeft(r.start) : null;
  const when = days == null ? null : days > 0 ? `через ${daysWord(days)}` : days === 0 ? "виліт сьогодні" : r.end && daysLeft(r.end) >= 0 ? "у турі" : "тур завершився";
  const left = r.price == null ? null : Math.round((r.price - (r.paid ?? 0)) * 100) / 100;
  const late = !!left && left > 0 && !!r.due && daysLeft(r.due) < 0;
  if (!r.start && r.price == null) return null;
  return (
    <div className="deal-trip small">
      {r.start && <div><span>{dm(r.start)}{r.end ? ` - ${dm(r.end)}` : ""}</span><b className={days != null && days >= 0 && days <= 14 ? "soon" : undefined}>{when}</b></div>}
      {left != null && <div>
        <span>сплачено {eur(r.paid ?? 0)}</span>
        {left > 0 ? <b className={late ? "late" : undefined}>ще {eur(left)}{r.due ? ` до ${dm(r.due)}` : ""}</b> : <b className="paid-ok">{left < 0 ? `переплата ${eur(-left)}` : "оплачено"}</b>}
      </div>}
    </div>
  );
}

/** Воронка угод: колонки-етапи, перетягування картки змінює етап, дошку можна тягнути рукою */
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
  // «Непрочитані» і «Писали сьогодні» - кнопками над дошкою, «Мої» і «Чекають відповіді» - у вікні фільтрів (запис 140)
  const [quick, setQuick] = useStored<{ mine?: boolean; unread?: boolean; waiting?: boolean; starred?: boolean }>("crm.deals.quick", {});
  const today = filter.activity === "today";
  const fullFilter: Filter = {
    ...filter, q: term || undefined,
    ...(quick.mine ? { responsibleUserIds: [me.id] } : {}), ...(quick.unread ? { unreadOnly: true } : {}), ...(quick.waiting ? { waitingOnly: true } : {}), ...(quick.starred ? { starred: true } : {}),
  };
  const query = `pipeline=${pipe}&f=${fq(fullFilter)}`;
  // Скільки карток показано в колонках, які менеджер догорнув; нова воронка чи фільтр - знову з першої порції
  const [shown, setShown] = useState<{ query: string; limits: Record<string, number> }>({ query, limits: {} });
  const limits = shown.query === query ? shown.limits : {};
  const limitsParam = Object.entries(limits).map(([id, n]) => `${id}:${n}`).join(",");
  const { data, reload, setData } = useData<Board>(`/api/deals/board?${query}${limitsParam ? `&limits=${limitsParam}` : ""}`, 5000, { stamped: true, keep: true });
  const columns = new Map((data?.columns ?? []).map((c) => [c.stageId, c]));
  function loadMore(col: Column | undefined) {
    if (!col || col.cards.length >= col.total) return;
    const want = col.cards.length + PAGE;
    if ((limits[col.stageId] ?? PAGE) >= want) return;
    setShown({ query, limits: { ...limits, [col.stageId]: want } });
  }
  const [dragId, setDragId] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  // Куди впаде картка всередині колонки: після цієї угоди (null - на початок) - запис 85
  const [dropAfter, setDropAfter] = useState<{ stageId: string; id: string | null } | null>(null);
  const [lost, setLost] = useState<{ card: Card; stageId: string } | null>(null);
  const [settings, setSettings] = useState(false);
  const [newPipe, setNewPipe] = useState(false);
  const [trash, setTrash] = useState(false);
  const p = pipelines?.find((x) => x.code === pipe) ?? pipelines?.[0];
  const canEdit = canDo(me, "deals", "edit");
  const canSetup = canExtra(me, "pipelines_setup");
  useEffect(() => { if (pipelines && !pipelines.some((x) => x.code === pipe) && pipelines[0]) setPipe(pipelines[0].code); }, [pipelines, pipe]);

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

  /** Картка одразу стає на нове місце, не чекаючи сервера */
  function show(card: Card, stageId: string, afterId: string | null) {
    if (!data) return;
    const sum = card.advancePaidAt ? Number(card.amountEur ?? 0) : 0;
    const known = data.columns.some((c) => c.stageId === stageId) ? data.columns : [...data.columns, { stageId, total: 0, sum: 0, cards: [] }];
    setData({ stamp: "", columns: known.map((c) => {
      const had = c.stageId === card.stageId, gets = c.stageId === stageId;
      if (!had && !gets) return c;
      const cards = c.cards.filter((x) => x.id !== card.id);
      if (gets) cards.splice(afterId ? cards.findIndex((x) => x.id === afterId) + 1 : 0, 0, { ...card, stageId });
      return { ...c, cards, total: c.total - (had ? 1 : 0) + (gets ? 1 : 0), sum: c.sum - (had ? sum : 0) + (gets ? sum : 0) };
    }) });
  }

  /** Кинули картку в колонку: зміна етапу (якщо інший) і місце після картки afterId (null - на початку) */
  async function drop(card: Card, stageId: string, afterId: string | null, lostReason?: string) {
    const moved = card.stageId !== stageId;
    if (moved && !lostReason && p?.stages.find((s) => s.id === stageId)?.kind === "lost") return setLost({ card, stageId });
    show(card, stageId, afterId);
    try {
      if (moved) await api(`/api/deals/${card.id}/stage`, { body: { stageId, expectedStageId: card.stageId, lostReason } });
      await api("/api/deals/order", { body: { dealId: card.id, stageId, afterId } });
    } catch (e) { toast((e as ApiError).message, true); }
    reload();
  }

  /** Зірочка видна одразу на всіх угодах людини; якщо відкриті «Обрані», знята картка зникне після перечитування */
  function starCard(clientId: string, on: boolean, saved: boolean) {
    if (saved) return reload();
    if (data) setData({ stamp: "", columns: data.columns.map((c) => ({ ...c, cards: c.cards.map((x) => (x.clientId === clientId ? { ...x, starred: on } : x)) })) });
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
        <button className={`chip star-chip ${quick.starred ? "active" : ""}`} aria-pressed={!!quick.starred} onClick={() => setQuick({ ...quick, starred: !quick.starred })}><Icon name="star" size={14} /> Обрані</button>
        <button className={`chip ${quick.unread ? "active" : ""}`} aria-pressed={!!quick.unread} onClick={() => setQuick({ ...quick, unread: !quick.unread })}>Непрочитані</button>
        <button className={`chip ${today ? "active" : ""}`} aria-pressed={today} onClick={() => setFilter(cleanFilter({ ...filter, activity: today ? undefined : "today" }))}>Писали сьогодні</button>
        <FilterButton value={filter} onChange={setFilter} pipelineCode={p?.code}
          search={{ value: q, onChange: setQ, placeholder: "Пошук: імʼя, телефон, @нік" }}
          quick={<>
            <button className={`chip ${quick.mine ? "active" : ""}`} onClick={() => setQuick({ ...quick, mine: !quick.mine })}>Мої</button>
            <button className={`chip ${quick.waiting ? "active" : ""}`} onClick={() => setQuick({ ...quick, waiting: !quick.waiting })}>Чекають відповіді</button>
          </>}
          footerExtra={isAdmin(me) ? <button className="btn btn-ghost" onClick={() => setTrash(true)}><Icon name="trash" size={14} /> Видалені угоди</button> : null}
          fields={["responsible", "stages", "source", "direction", "tags", "status", "created", "messages", "utm", "platforms"]} />
        {canSetup && p && <button className="icon-btn" title="Налаштування воронки" aria-label="Налаштування воронки" onClick={() => setSettings(true)}><Icon name="gear" size={18} /></button>}
      </div>
      {!p ? <Empty>Завантаження…</Empty> : (
        <div ref={board} className={`board ${grabbing ? "grabbing" : ""}`} onMouseDown={onMouseDown} onDragOver={onBoardDragOver}>
          {p.stages.map((s) => {
            const col = columns.get(s.id);
            const items = col?.cards ?? [];
            const lastId = items.at(-1)?.id ?? null;
            return (
              <div key={s.id} className={`col ${over === s.id ? "drop" : ""}`}
                onDragOver={(e) => {
                  if (!canEdit || !dragId) return;
                  e.preventDefault(); setOver(s.id);
                  if (!(e.target as HTMLElement).closest(".deal") && (dropAfter?.stageId !== s.id || dropAfter.id !== lastId)) setDropAfter({ stageId: s.id, id: lastId });
                }}
                onDragLeave={(e) => { if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setOver(null); }}
                onDrop={(e) => {
                  e.preventDefault(); setOver(null);
                  const card = data?.columns.flatMap((c) => c.cards).find((x) => x.id === dragId);
                  let after = dropAfter?.stageId === s.id ? dropAfter.id : lastId;
                  // Кинули на своє ж місце - орієнтир на картку вище
                  if (card && after === card.id) after = items[items.findIndex((x) => x.id === card.id) - 1]?.id ?? null;
                  setDropAfter(null); setDragId(null);
                  if (card) drop(card, s.id, after);
                }}>
                <div className="col-head" style={{ borderTopColor: s.color ?? "var(--hairline)" }}>
                  <span className="ellipsis" style={{ flex: 1 }}>{s.name}</span>
                  {!!col?.sum && <span className="small muted">{eur(col.sum)}</span>}
                  <span className="col-count">{num(col?.total ?? 0)}</span>
                </div>
                <div className="col-body" onScroll={(e) => { const el = e.currentTarget; if (el.scrollHeight - el.scrollTop - el.clientHeight < 600) loadMore(col); }}>
                  {items.map((r, i) => {
                    const prevId = items[i - 1]?.id ?? null;
                    const mark = dragId && dragId !== r.id && over === s.id && dropAfter?.stageId === s.id;
                    return (
                      <div key={r.id} className={`deal ${dragId === r.id ? "dragging" : ""} ${mark && dropAfter.id === prevId ? "drop-before" : ""}`} draggable={canEdit}
                        onDragStart={(e) => { e.dataTransfer.setData("text/plain", r.id); e.dataTransfer.effectAllowed = "move"; setDragId(r.id); }}
                        onDragEnd={() => { setDragId(null); setOver(null); setDropAfter(null); }}
                        onDragOver={(e) => {
                          if (!canEdit || !dragId || dragId === r.id) return;
                          const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                          const id = e.clientY > rect.top + rect.height / 2 ? r.id : prevId;
                          if (dropAfter?.stageId !== s.id || dropAfter.id !== id) setDropAfter({ stageId: s.id, id });
                        }}
                        onClick={() => tabs.open(r.clientId, r.clientName, { deal: r.id })}>
                        <div className="deal-top">
                          <Avatar name={r.clientName} src={r.clientAvatar} size="sm" />
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div className="deal-title ellipsis">{r.clientName}</div>
                            {r.direction && <div className="small muted ellipsis">{r.direction}</div>}
                          </div>
                          {r.unreadCount > 0 && <span className="unread">{r.unreadCount}</span>}
                          <StarButton clientId={r.clientId} on={r.starred} onChange={(on, saved) => starCard(r.clientId, on, saved)} />
                        </div>
                        <TripLines r={r} />
                        {r.lastText && <div className={`deal-last ${r.askedAt ? "waiting" : ""}`} title={r.askedAt ? "Клієнт чекає відповіді" : undefined}>{r.lastDir === "out" ? "Ви: " : ""}{r.lastText}</div>}
                        <div className="deal-foot">
                          <SourcePill type={r.inquiryType} />
                          {r.amountEur && r.advancePaidAt && r.price == null && <span className="small" style={{ fontWeight: 600 }}>{eur(r.amountEur)}</span>}
                          <span className="small muted nowrap" style={{ marginLeft: "auto" }}>{timeShort(r.lastActivityAt)}</span>
                          {r.responsibleUserId && <Avatar name={users?.find((u) => u.id === r.responsibleUserId)?.fullName} size="xs" />}
                        </div>
                      </div>
                    );
                  })}
                  {dragId && over === s.id && dropAfter?.stageId === s.id && dropAfter.id === lastId && lastId !== dragId && <div className="drop-end" />}
                  {col && items.length < col.total && <button className="btn btn-sm btn-ghost" onClick={() => loadMore(col)}>Ще {num(col.total - items.length)}</button>}
                </div>
              </div>
            );
          })}
        </div>
      )}
      {lost && <LostReasonModal onClose={() => setLost(null)} onSave={(reason) => { const l = lost; setLost(null); drop(l.card, l.stageId, null, reason); }} />}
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
      <p className="muted small">Клієнт і переписка лишаться.</p>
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
