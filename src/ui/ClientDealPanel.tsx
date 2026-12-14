"use client";
import { useMemo, useState } from "react";
import { api, ApiError } from "./api";
import { BookingsBox } from "./BookingsBox";
import { MembersBox } from "./MembersBox";
import { askConfirm, askText, Avatar, Modal, PlatformPill, SourcePill, toast } from "./components";
import { dateTime, eur } from "./format";
import { INQUIRY } from "./labels";
import { canDo, useMe, useTabs } from "./Shell";
import type { ClientCard, Deal, Direction, Pipeline, Touchpoint, UserLite } from "./types";
import { useData, useRef0 } from "./useData";

const AUDIENCE: Record<string, string> = { cold: "холодна", retarget: "ретаргет", lookalike: "схожа", other: "інша" };

/** Права панель: клієнт, його відкрита угода (етап, напрямок, сума, відповідальний) і джерела звернень */
export function ClientDealPanel({ clientId, focusDealId, onChanged, hideClient, onFocusDeal, onDeleteDeal }: { clientId: string; focusDealId?: string; onChanged?: () => void; hideClient?: boolean; onFocusDeal?: (id: string) => void; onDeleteDeal?: (d: Deal) => void }) {
  const me = useMe();
  const tabs = useTabs();
  const { data: card, reload } = useData<ClientCard>(`/api/clients/${clientId}`, 15000);
  const pipelines = useRef0<Pipeline[]>("/api/pipelines");
  const users = useRef0<UserLite[]>("/api/users");
  const directions = useRef0<Direction[]>("/api/directions");
  const departures = useRef0<DepartureRow[]>(canDo(me, "departures", "view") ? "/api/departures" : null);
  const [lost, setLost] = useState<{ deal: Deal; stageId: string } | null>(null);
  const [moveOpen, setMoveOpen] = useState(false);

  const deals = card?.deals ?? [];
  const deal = useMemo(() => deals.find((d) => d.id === focusDealId) ?? deals.find((d) => d.status === "open") ?? deals[0], [deals, focusDealId]);
  if (!card) return <div className="muted" style={{ minHeight: 360 }}>Завантаження…</div>;
  const c = card.client;
  const pipe = pipelines?.find((p) => p.id === deal?.pipelineId);
  const canEdit = canDo(me, "deals", "edit");

  async function moveStage(d: Deal, stageId: string, lostReason?: string) {
    const st = pipe?.stages.find((s) => s.id === stageId);
    if (st?.kind === "lost" && !lostReason) return setLost({ deal: d, stageId });
    try {
      await api(`/api/deals/${d.id}/stage`, { body: { stageId, expectedStageId: d.stageId, lostReason } });
      toast(`Етап: ${st?.name}`);
      reload(); onChanged?.();
    } catch (e) {
      toast((e as ApiError).message, true); reload();
    }
  }

  async function patchDeal(d: Deal, field: keyof Deal, value: string | null) {
    try {
      await api(`/api/deals/${d.id}`, { method: "PATCH", body: { patch: { [field]: value }, expected: { [field]: d[field] } } });
      reload(); onChanged?.();
    } catch (e) {
      toast((e as ApiError).message, true); reload();
    }
  }

  const tpOf = (d: Deal) => card.touchpoints.filter((t) => t.dealId === d.id);

  return (
    <>
      {!hideClient && <>
      <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
        <Avatar name={c.displayName} />
        <div style={{ minWidth: 0, flex: 1 }}>
          <a href={`/clients/${c.id}`} onClick={(e) => { e.preventDefault(); tabs.open(c.id, c.displayName); }} className="ellipsis link-accent" style={{ fontSize: 16, display: "block" }}>{c.displayName}</a>
          <div className="small muted">Клієнт з {new Date(c.firstTouchAt ?? c.createdAt).toLocaleDateString("uk-UA")}</div>
        </div>
      </div>

      {card.tags.length > 0 && <div className="chips">{card.tags.map((t) => <span key={t.code} className="pill">{t.name}</span>)}</div>}

      <dl className="kv">
        {c.primaryPhone && <><dt>Телефон</dt><dd>{c.primaryPhone}</dd></>}
        {c.primaryEmail && <><dt>Email</dt><dd className="ellipsis">{c.primaryEmail}</dd></>}
        {c.birthDate && <><dt>День народження</dt><dd>{new Date(c.birthDate).toLocaleDateString("uk-UA", { day: "numeric", month: "long" })}</dd></>}
        <dt>Канали</dt>
        <dd style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          {card.identities.map((i) => (
            <span key={i.identity.id} style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <PlatformPill platform={i.account.platform} />
              <span className="small ellipsis">{i.identity.username ? `@${i.identity.username}` : i.identity.displayName ?? ""}</span>
            </span>
          ))}
        </dd>
      </dl>

      <div className="divider" style={{ margin: 0 }} />
      </>}

      {!deal && <div className="muted">Угод ще немає.</div>}
      {!deal && <BookingsBox clientId={c.id} onChanged={() => { reload(); onChanged?.(); }} />}
      {deal && (
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12 }}>
            <h3 style={{ flex: 1 }} className="ellipsis">{deal.title}</h3>
            {deal.status !== "open" && <span className="pill">{deal.status === "won" ? "Успішно" : "Відмова"}</span>}
          </div>
          <div className="field">
            <label className="label" style={{ display: "flex", alignItems: "center" }}>
              <span style={{ flex: 1, whiteSpace: "nowrap" }}>Етап{pipe ? ` · ${pipe.name}` : ""}</span>
              {canEdit && <button className="btn btn-sm btn-ghost" style={{ height: 22, padding: "0 4px" }} onClick={() => setMoveOpen(true)}>Інша воронка</button>}
            </label>
            <select className="select" disabled={!canEdit} value={deal.stageId} onChange={(e) => moveStage(deal, e.target.value)}>
              {pipe?.stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
          <AdvanceBox deal={deal} canEdit={canEdit} onDone={() => { reload(); onChanged?.(); }} />
          <div className="field">
            <label className="label">Напрямок</label>
            <select className="select" disabled={!canEdit} value={deal.directionId ?? ""} onChange={(e) => patchDeal(deal, "directionId", e.target.value || null)}>
              <option value="">— не визначено —</option>
              {directions?.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </div>
          {departures && (
            <div className="field">
              <label className="label">Виїзд (заїзд)</label>
              <select className="select" disabled={!canEdit} value={deal.departureId ?? ""} onChange={(e) => patchDeal(deal, "departureId", e.target.value || null)}>
                <option value="">— не обрано —</option>
                {departuresFor(departures, deal).map((d) => (
                  <option key={d.departure.id} value={d.departure.id}>{d.departure.title}{d.departure.status ? ` · ${d.departure.status}` : ""}</option>
                ))}
              </select>
            </div>
          )}
          <div className="grid-2" style={{ gap: 10 }}>
            {/* Сума має сенс лише після авансу - у ліда її немає (запис 82) */}
            {deal.advancePaidAt && <div className="field">
              <label className="label">Сума, €</label>
              <input className="input" disabled={!canEdit} defaultValue={deal.amountEur ?? ""} key={deal.id + (deal.amountEur ?? "")} inputMode="decimal"
                onBlur={(e) => { const v = e.target.value.replace(",", ".").replace(/\s/g, ""); if (v !== (deal.amountEur ?? "")) patchDeal(deal, "amountEur", v || null); }} />
            </div>}
            <div className="field">
              <label className="label">Відповідальний</label>
              <select className="select" disabled={!canEdit} value={deal.responsibleUserId ?? ""} onChange={(e) => patchDeal(deal, "responsibleUserId", e.target.value || null)}>
                <option value="">—</option>
                {users?.map((u) => <option key={u.id} value={u.id}>{u.fullName}</option>)}
              </select>
            </div>
          </div>
          <dl className="kv">
            <dt>Джерело</dt><dd><SourcePill type={deal.inquiryType} /> {deal.isRepeat && deal.inquiryType !== "repeat" && <span className="pill">Повторне</span>}</dd>
            <dt>Створено</dt><dd>{dateTime(deal.createdAt)}</dd>
            <dt>Перша відповідь</dt><dd>{deal.firstResponseAt ? dateTime(deal.firstResponseAt) : <span style={{ color: "var(--accent2-active)" }}>ще немає</span>}</dd>
          </dl>
          {/* Після авансу відкрита угода - це вже клієнт; причину відмови вказують для лідів і закритих угод */}
          {!(deal.status === "open" && deal.advancePaidAt) && <LostReasonField deal={deal} canEdit={canEdit} lostStageId={pipe?.stages.find((s) => s.kind === "lost")?.id ?? null}
            onPatch={(v) => patchDeal(deal, "lostReason", v)} onMoveLost={(stageId, r) => moveStage(deal, stageId, r)} />}
          {tpOf(deal).length > 0 && (
            <div style={{ marginTop: 16 }}>
              <div className="label">Звідки прийшов</div>
              {tpOf(deal).map((t) => <TouchpointRow key={t.id} t={t} />)}
            </div>
          )}
          <MembersBox dealId={deal.id} hasDeparture={!!deal.departureId} onChanged={() => { reload(); onChanged?.(); }} />
        </div>
      )}

      {deals.length > 1 && (
        <div>
          <div className="label">Усі угоди клієнта</div>
          {deals.map((d) => (
            <div key={d.id} className="small" onClick={onFocusDeal ? () => onFocusDeal(d.id) : undefined}
              style={{ display: "flex", gap: 8, padding: "6px 4px", borderBottom: "1px solid var(--hairline-soft)", cursor: onFocusDeal ? "pointer" : undefined, background: d.id === deal?.id ? "var(--surface-soft)" : undefined, borderRadius: 6 }}>
              <span className="ellipsis" style={{ flex: 1 }}>{d.title}</span>
              <span className="muted">{d.status === "open" ? "відкрита" : d.status === "won" ? "успішна" : "відмова"}</span>
              <span>{eur(d.amountEur)}</span>
            </div>
          ))}
        </div>
      )}

      {moveOpen && deal && pipelines && (
        <MovePipelineModal deal={deal} pipelines={pipelines} onClose={() => setMoveOpen(false)} onDone={() => { setMoveOpen(false); reload(); onChanged?.(); }} />
      )}
      {lost && (
        <LostReasonModal onClose={() => setLost(null)} onSave={(r) => { const l = lost; setLost(null); moveStage(l.deal, l.stageId, r); }} />
      )}
    </>
  );
}

type DepartureRow = { departure: { id: string; title: string; startDate: string | null; endDate: string | null; status: string | null; directionId: string | null } };

/** Виїзди для вибору: того самого напрямку (якщо він визначений), майбутні, плюс уже обраний */
function departuresFor(list: DepartureRow[], deal: Deal) {
  const today = new Date().toISOString().slice(0, 10);
  return list.filter((d) => d.departure.id === deal.departureId
    || ((!deal.directionId || d.departure.directionId === deal.directionId) && (!d.departure.endDate || d.departure.endDate >= today)));
}

/** «Аванс отримано» (записи 33, 35): угода сама переходить у воронку «Продукт», людина стає клієнтом */
function AdvanceBox({ deal, canEdit, onDone }: { deal: Deal; canEdit: boolean; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  async function mark() {
    const v = await askText({ title: "Аванс отримано", text: "Угода перейде у воронку «Продукт» на етап «Бронь / оплата», людина зʼявиться в розділі «Клієнти».", label: "Сума авансу, €", placeholder: "Наприклад 500", ok: "Зберегти", required: false });
    if (v === null) return;
    const amount = v.replace(",", ".").replace(/\s/g, "");
    if (amount && !/^\d+(\.\d{1,2})?$/.test(amount)) return toast("Сума - лише число, наприклад 500", true);
    setBusy(true);
    try { await api(`/api/deals/${deal.id}/advance`, { body: { amountEur: amount || null } }); toast("Аванс відмічено"); onDone(); }
    catch (e) { toast((e as ApiError).message, true); }
    finally { setBusy(false); }
  }
  if (deal.advancePaidAt) {
    return (
      <div className="small" style={{ background: "var(--accent-soft)", color: "var(--accent-active)", borderRadius: 8, padding: "8px 10px", marginBottom: 14 }}>
        Аванс отримано {new Date(deal.advancePaidAt).toLocaleDateString("uk-UA")}{deal.advanceAmountEur ? ` · ${eur(deal.advanceAmountEur)}` : ""}
      </div>
    );
  }
  if (!canEdit || deal.status !== "open") return null;
  return <button className="btn btn-sm btn-primary" style={{ marginBottom: 14 }} disabled={busy} onClick={mark}>Аванс отримано</button>;
}

/** Ручний перенос угоди в іншу воронку (запис 34) */
function MovePipelineModal({ deal, pipelines, onClose, onDone }: { deal: Deal; pipelines: Pipeline[]; onClose: () => void; onDone: () => void }) {
  const others = pipelines.filter((p) => p.id !== deal.pipelineId && p.isActive !== false);
  const [pid, setPid] = useState(others[0]?.id ?? "");
  const stages = others.find((p) => p.id === pid)?.stages.filter((s) => s.kind === "open") ?? [];
  const [sid, setSid] = useState("");
  const stageId = sid && stages.some((s) => s.id === sid) ? sid : stages[0]?.id ?? "";
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try { await api(`/api/deals/${deal.id}/pipeline`, { body: { stageId, expectedStageId: deal.stageId } }); toast("Угоду перенесено"); onDone(); }
    catch (e) { toast((e as ApiError).message, true); setBusy(false); }
  }
  return (
    <Modal title="Перенести в іншу воронку" onClose={onClose}
      footer={<><button className="btn btn-ghost" onClick={onClose}>Скасувати</button><button className="btn btn-primary" disabled={!stageId || busy} onClick={save}>Перенести</button></>}>
      <div className="field"><label className="label">Воронка</label>
        <select className="select" value={pid} onChange={(e) => setPid(e.target.value)}>{others.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
      </div>
      <div className="field"><label className="label">Етап</label>
        <select className="select" value={stageId} onChange={(e) => setSid(e.target.value)}>{stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
      </div>
      <div className="small muted">Історія етапів збережеться, перенос буде видно в переписці системним рядком.</div>
    </Modal>
  );
}

/** Превʼю оголошення: картинка за посиланням Meta, яке передав Zernio; файл у CRM не зберігається (запис 37) */
function AdPreview({ t }: { t: Touchpoint }) {
  const [broken, setBroken] = useState(false);
  const p = ((t.raw as Record<string, unknown> | null)?.preview ?? null) as { photoUrl?: string | null; videoUrl?: string | null; postId?: string | null; sourceUrl?: string | null; body?: string | null } | null;
  if (!p || (!p.photoUrl && !p.sourceUrl && !p.body)) return null;
  return (
    <div className="ad-preview">
      {p.photoUrl && !broken && <img src={p.photoUrl} alt="" referrerPolicy="no-referrer" loading="lazy" onError={() => setBroken(true)} />}
      <div className="small" style={{ minWidth: 0 }}>
        {p.body && <div className="muted" style={{ display: "-webkit-box", WebkitLineClamp: 3, WebkitBoxOrient: "vertical", overflow: "hidden" }}>{p.body}</div>}
        {p.sourceUrl && <a className="link-accent" href={p.sourceUrl} target="_blank" rel="noreferrer">Відкрити оголошення</a>}
        {p.videoUrl && !p.sourceUrl && <a className="link-accent" href={p.videoUrl} target="_blank" rel="noreferrer">Відео оголошення</a>}
      </div>
    </div>
  );
}

function TouchpointRow({ t }: { t: Touchpoint }) {
  const details = [t.campaignName && `кампанія: ${t.campaignName}`, t.adsetName && `група: ${t.adsetName}`, t.adTitle ? `оголошення: ${t.adTitle}` : t.adId ? `оголошення ${t.adId}` : null].filter(Boolean);
  const utm = ([["source", t.utmSource], ["medium", t.utmMedium], ["campaign", t.utmCampaign], ["content", t.utmContent], ["term", t.utmTerm]] as const).filter(([, v]) => v);
  return (
    <div style={{ padding: "8px 0", borderBottom: "1px solid var(--hairline-soft)" }}>
      <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
        <span className="pill">{INQUIRY[t.inquiryType] ?? t.inquiryType}</span>
        {t.audience && t.audience !== "other" && <span className="small muted">аудиторія: {AUDIENCE[t.audience]}</span>}
        {t.geo && <span className="pill">{t.geo}</span>}
        <span className="small muted" style={{ marginLeft: "auto" }}>{dateTime(t.occurredAt)}</span>
      </div>
      {details.length > 0 && <div className="small muted" style={{ marginTop: 4 }}>{details.join(" · ")}</div>}
      <AdPreview t={t} />
      {utm.length > 0 && <div className="small" style={{ marginTop: 4, display: "flex", gap: 4, flexWrap: "wrap" }}>{utm.map(([k, v]) => <span key={k} className="pill" title={`utm_${k}`}>utm_{k}: {v}</span>)}</div>}
    </div>
  );
}

/** Причини відмови (запис 90) - той самий список, що був у Kommo */
export const LOST_REASONS = ["Ігнорування після отримання програми", "Неякісно опрацьовані ліди", "Висока ціна", "Не підходять дати",
  "Не підходить вік дітей", "Не підходить формат подорожі", "Не актуально зараз", "Обрали інший тур", "Інше"];

/**
 * Поле «Причина відмови» в угоді (запис 90): список причин як у Kommo + «Інше» з власним текстом.
 * Для відкритої угоди вибір причини переносить її в етап відмови (після підтвердження).
 */
function LostReasonField({ deal, canEdit, lostStageId, onPatch, onMoveLost }: { deal: Deal; canEdit: boolean; lostStageId: string | null; onPatch: (v: string | null) => void; onMoveLost: (stageId: string, r: string) => void }) {
  const cur = deal.lostReason ?? "";
  const known = !cur || LOST_REASONS.includes(cur);
  const [custom, setCustom] = useState(false);
  const showOther = custom || (!known && !!cur);
  async function pick(v: string) {
    if (v === "Інше") { setCustom(true); return; }
    setCustom(false);
    if (deal.status === "open") {
      if (!v || !lostStageId) return;
      if (!(await askConfirm({ title: "Закрити угоду як відмову?", text: `Причина: «${v}». Угода перейде в етап відмови.`, ok: "Закрити" }))) return;
      return onMoveLost(lostStageId, v);
    }
    onPatch(v || null);
  }
  async function saveOther(v: string) {
    const t = v.trim();
    if (!t || t === cur) return;
    if (deal.status === "open") {
      if (!lostStageId || !(await askConfirm({ title: "Закрити угоду як відмову?", text: `Причина: «${t}».`, ok: "Закрити" }))) return;
      return onMoveLost(lostStageId, t);
    }
    onPatch(t);
  }
  return (
    <div className="field" style={{ marginTop: 12 }}>
      <label className="label">Причина відмови{deal.status === "open" && <span className="muted" style={{ fontWeight: 400 }}> · вибір закриє угоду</span>}</label>
      <select className="select" disabled={!canEdit || deal.status === "won"} value={showOther ? "Інше" : cur} onChange={(e) => pick(e.target.value)}>
        <option value="">— не вказано —</option>
        {LOST_REASONS.map((r) => <option key={r} value={r}>{r}</option>)}
      </select>
      {showOther && <input className="input" style={{ marginTop: 8 }} placeholder="Опишіть причину й натисніть Enter" defaultValue={known ? "" : cur} key={deal.id + cur}
        disabled={!canEdit} onBlur={(e) => saveOther(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />}
    </div>
  );
}

export function LostReasonModal({ onClose, onSave }: { onClose: () => void; onSave: (r: string) => void }) {
  const [r, setR] = useState("");
  const [other, setOther] = useState("");
  const value = r === "Інше" ? other.trim() : r;
  return (
    <Modal title="Причина відмови" onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Скасувати</button><button className="btn btn-primary" disabled={!value} onClick={() => onSave(value)}>Зберегти</button></>}>
      <div className="chips">
        {LOST_REASONS.map((x) => <button key={x} className={`chip ${r === x ? "active" : ""}`} onClick={() => setR(x)}>{x}</button>)}
      </div>
      {r === "Інше" && <input className="input" style={{ marginTop: 12 }} placeholder="Опишіть причину" value={other} onChange={(e) => setOther(e.target.value)} autoFocus />}
    </Modal>
  );
}

