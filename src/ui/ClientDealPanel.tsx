"use client";
import { useMemo, useState } from "react";
import { api, ApiError } from "./api";
import { ACCOUNTS, BookingsBox } from "./BookingsBox";
import { MembersBox } from "./MembersBox";
import { askConfirm, Avatar, Modal, PlatformPill, SourcePill, toast } from "./components";
import { dateTime, eur } from "./format";
import { INQUIRY } from "./labels";
import { canDo, useMe, useTabs } from "./Shell";
import type { Client, ClientCard, Deal, Direction, Passport, Pipeline, Touchpoint, UserLite } from "./types";
import { COUNTRIES, countryByPhone } from "../lib/country";
import { useData, useRef0 } from "./useData";
import { PreviewCard } from "./PreviewCard";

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
  const [enrollOpen, setEnrollOpen] = useState(false);

  const deals = card?.deals ?? [];
  const deal = useMemo(() => deals.find((d) => d.id === focusDealId) ?? deals.find((d) => d.status === "open") ?? deals[0], [deals, focusDealId]);
  if (!card) return <div className="muted" style={{ minHeight: 360 }}>Завантаження…</div>;
  const c = card.client;
  const pipe = pipelines?.find((p) => p.id === deal?.pipelineId);
  const canEdit = canDo(me, "deals", "edit");
  /** Лід - угода до авансу у воронці продажів (запис 97): легка картка без паспорта, учасників і оплат */
  const isLead = !!deal && !deal.advancePaidAt && (!pipe || pipe.code === "main" || !["product", "retention"].includes(pipe.code));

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
            {isLead && deal.status === "open" && <span className="pill">Лід</span>}
          </div>
          <div className="field">
            <label className="label" style={{ display: "flex", alignItems: "center" }}>
              <span style={{ flex: 1, whiteSpace: "nowrap" }}>Етап{pipe ? ` · ${pipe.name}` : ""}</span>
              {canEdit && <button className="btn btn-sm btn-ghost" style={{ height: 22, padding: "0 4px" }} onClick={() => setMoveOpen(true)}>Інша воронка</button>}
            </label>
            <select className="select" disabled={!canEdit} value={deal.stageId} onChange={(e) => moveStage(deal, e.target.value)}>
              {!pipe?.stages.some((s) => s.id === deal.stageId) && <option value={deal.stageId}>{deal.status === "won" ? "Завершено" : "—"}</option>}
              {pipe?.stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
          {!isLead && <AdvanceBox deal={deal} />}
          <div className="grid-2" style={{ gap: 10 }}>
            <div className="field">
              <label className="label">Напрямок</label>
              <select className="select" disabled={!canEdit} value={deal.directionId ?? ""} onChange={(e) => patchDeal(deal, "directionId", e.target.value || null)}>
                <option value="">— не визначено —</option>
                {directions?.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
            </div>
            <div className="field">
              <label className="label">Менеджер</label>
              <select className="select" disabled={!canEdit} value={deal.responsibleUserId ?? ""} onChange={(e) => patchDeal(deal, "responsibleUserId", e.target.value || null)}>
                <option value="">—</option>
                {users?.map((u) => <option key={u.id} value={u.id}>{u.fullName}</option>)}
              </select>
            </div>
          </div>
          <CountryField client={c} canEdit={canDo(me, "clients", "edit")} onSaved={reload} />
          {/* Запис 114: ліду ставлять одну дату заїзду, яка йому підходить - так видно, скільки людей цікавляться кожним виїздом */}
          {isLead && departures && (
            <div className="field">
              <label className="label">Цікавить заїзд</label>
              <select className="select" disabled={!canEdit} value={deal.departureId ?? ""} onChange={(e) => patchDeal(deal, "departureId", e.target.value || null)}>
                <option value="">— дата ще не обрана —</option>
                {departuresFor(departures, deal).map((d) => (
                  <option key={d.departure.id} value={d.departure.id}>{d.departure.title}{d.departure.seatLimit ? ` · вільно ${Math.max(0, d.departure.seatLimit - (d.booked ?? 0))}` : ""}</option>
                ))}
              </select>
            </div>
          )}
          {!isLead && departures && (
            <div className="grid-2" style={{ gap: 10 }}>
              <div className="field">
                <label className="label">Виїзд (заїзд)</label>
                <select className="select" disabled={!canEdit} value={deal.departureId ?? ""} onChange={(e) => patchDeal(deal, "departureId", e.target.value || null)}>
                  <option value="">— не обрано —</option>
                  {departuresFor(departures, deal).map((d) => (
                    <option key={d.departure.id} value={d.departure.id}>{d.departure.title}{d.departure.status ? ` · ${d.departure.status}` : ""}</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label className="label">Сума, €</label>
                <input className="input" disabled={!canEdit} defaultValue={deal.amountEur ?? ""} key={deal.id + (deal.amountEur ?? "")} inputMode="decimal"
                  onBlur={(e) => { const v = e.target.value.replace(",", ".").replace(/\s/g, ""); if (v !== (deal.amountEur ?? "")) patchDeal(deal, "amountEur", v || null); }} />
              </div>
            </div>
          )}
          {/* Причину відмови вказують для лідів і закритих угод; у клієнта після авансу її немає */}
          {(isLead || deal.status === "lost") && <LostReasonField deal={deal} canEdit={canEdit} lostStageId={pipe?.stages.find((s) => s.kind === "lost")?.id ?? null}
            onPatch={(v) => patchDeal(deal, "lostReason", v)} onMoveLost={(stageId, r) => moveStage(deal, stageId, r)} />}
          {isLead && deal.status === "open" && canDo(me, "bookings", "create") && (
            enrollOpen
              ? <EnrollForm deal={deal} client={c} passport={card.passport ?? null} departures={departures ?? []} canPassport={!!me.permissions.sensitive.passport}
                  onClose={() => setEnrollOpen(false)} onDone={() => { setEnrollOpen(false); reload(); onChanged?.(); }} />
              : <button className="btn btn-primary enroll-btn" onClick={() => setEnrollOpen(true)}>Внести дані клієнта й оплату</button>
          )}
          {!isLead && <ClientDataBox deal={deal} clientId={c.id} onChanged={() => { reload(); onChanged?.(); }} />}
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

type DepartureRow = { departure: { id: string; title: string; startDate: string | null; endDate: string | null; status: string | null; directionId: string | null; priceEur?: string | null; advanceEur?: string | null; fullPaymentDaysBefore?: number | null; seatLimit?: number | null }; booked?: number };

/** Виїзди для вибору: того самого напрямку (якщо він визначений), майбутні, плюс уже обраний */
function departuresFor(list: DepartureRow[], deal: Deal) {
  const today = new Date().toISOString().slice(0, 10);
  return list.filter((d) => d.departure.id === deal.departureId
    || ((!deal.directionId || d.departure.directionId === deal.directionId) && (!d.departure.endDate || d.departure.endDate >= today)));
}

/** Аванс отримано: дата і сума (сам аванс вносять у формі «Внести дані клієнта й оплату» або оплатою учасника) */
function AdvanceBox({ deal }: { deal: Deal }) {
  if (!deal.advancePaidAt) return null;
  return (
    <div className="small" style={{ background: "var(--accent-soft)", color: "var(--accent-active)", borderRadius: 8, padding: "8px 10px", marginBottom: 14 }}>
      Аванс отримано {new Date(deal.advancePaidAt).toLocaleDateString("uk-UA")}{deal.advanceAmountEur ? ` · ${eur(deal.advanceAmountEur)}` : ""}
    </div>
  );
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
/** Креатив реклами - картка як в Instagram з маленькою копією в CRM (запис 119) */
function AdPreview({ t }: { t: Touchpoint }) {
  const p = ((t.raw as Record<string, unknown> | null)?.preview ?? null) as { photoUrl?: string | null; videoUrl?: string | null; postId?: string | null; sourceUrl?: string | null; body?: string | null } | null;
  if (!t.adId && (!p || (!p.photoUrl && !p.sourceUrl && !p.body))) return null;
  return (
    <PreviewCard previewKey={`tp:${t.id}`} head="Реклама" sub={t.adTitle ?? t.campaignName ?? null} caption={p?.body ?? null}
      href={p?.sourceUrl ?? p?.videoUrl ?? null} hrefLabel={p?.sourceUrl ? "Відкрити оголошення" : "Відео оголошення"} />
  );
}

type CommentMsg = { id: string; text: string | null; sentAt: string; meta: Record<string, string | boolean | null> | null };

/** Пост, під яким клієнт лишив коментар (запис 118) - у джерелі угоди */
function CommentSource({ clientId, at }: { clientId: string; at: string }) {
  const list = useRef0<CommentMsg[]>(`/api/clients/${clientId}/comments`);
  if (!list?.length) return null;
  const t = +new Date(at);
  const c = [...list].sort((a, b) => Math.abs(+new Date(a.sentAt) - t) - Math.abs(+new Date(b.sentAt) - t))[0]!;
  const m = c.meta ?? {};
  return (
    <div style={{ marginTop: 6 }}>
      <div className="small muted">Коментар: «{c.text ?? ""}»</div>
      <PreviewCard previewKey={`msg:${c.id}`} head={m.adTitle ? "Реклама" : "Пост"} sub={m.adTitle ? String(m.adTitle) : "коментар під цим постом"}
        caption={m.postText ? String(m.postText) : null} href={m.permalink ? String(m.permalink) : null} hrefLabel="Відкрити пост" />
    </div>
  );
}

export function TouchpointRow({ t, clientId }: { t: Touchpoint; clientId?: string }) {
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
      {t.inquiryType === "comment" && clientId && <CommentSource clientId={clientId} at={t.occurredAt} />}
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


/** Країна проживання (запис 97): якщо не вказана - підказка за кодом телефону; зберігається при виборі */
function CountryField({ client, canEdit, onSaved }: { client: Client; canEdit: boolean; onSaved: () => void }) {
  const guess = countryByPhone(client.primaryPhone);
  const value = client.country ?? "";
  async function save(v: string) {
    try { await api(`/api/clients/${client.id}`, { method: "PATCH", body: { patch: { country: v || null }, expected: { country: client.country ?? null } } }); onSaved(); }
    catch (e) { toast((e as ApiError).message, true); onSaved(); }
  }
  return (
    <div className="field">
      <label className="label">Країна проживання</label>
      <select className="select" disabled={!canEdit} value={value} onChange={(e) => save(e.target.value)}>
        <option value="">{guess ? `${guess} (за номером телефону)` : "— не вказано —"}</option>
        {[...new Set([...(value ? [value] : []), ...COUNTRIES])].map((n) => <option key={n} value={n}>{n}</option>)}
      </select>
    </div>
  );
}

const today = () => new Date().toISOString().slice(0, 10);
const minusDays = (d: string | null | undefined, n: number) => (d ? new Date(new Date(`${d}T12:00:00Z`).getTime() - n * 86400_000).toISOString().slice(0, 10) : "");
const money = (v: string) => v.replace(",", ".").replace(/[\s€]/g, "");
const isMoney = (v: string) => !v || /^\d+(\.\d{1,2})?$/.test(money(v));

/**
 * Форма «Внести дані клієнта й оплату» (запис 97) - розгортається прямо в угоді, без спливаючих вікон.
 * Після збереження угода переходить у «Продукт / Оплата», бронь рахується у виїзді.
 */
function EnrollForm({ deal, client, passport, departures, canPassport, onClose, onDone }: {
  deal: Deal; client: Client; passport: Passport | null; departures: DepartureRow[]; canPassport: boolean; onClose: () => void; onDone: () => void;
}) {
  const list = departuresFor(departures, deal);
  const pick = (id: string) => departures.find((d) => d.departure.id === id)?.departure;
  const initDep = deal.departureId ?? (list.length === 1 ? list[0]!.departure.id : "");
  const plan0 = (id: string) => {
    const d = pick(id);
    const price = d?.priceEur ? String(Number(d.priceEur)) : "";
    const adv = d?.advanceEur ? String(Number(d.advanceEur)) : "600";
    const fin = price ? String(Math.max(0, Number(price) - Number(adv))) : "";
    return { price, advAmount: adv, advDue: today(), secAmount: "", secDue: "", finAmount: fin, finDue: minusDays(d?.startDate, d?.fullPaymentDaysBefore ?? 30) };
  };
  const [f, setF] = useState({
    departureId: initDep, lastName: client.lastName ?? "", firstName: client.firstName ?? "", birthDate: client.birthDate?.slice(0, 10) ?? "", phone: client.primaryPhone ?? "",
    series: passport?.series ?? "", number: passport?.number ?? "", validUntil: passport?.validUntil ?? "", latin: passport?.fullNameLatin ?? "",
    ...plan0(initDep), paidNow: true, paidAmount: "", paidAt: today(), account: ACCOUNTS[0]!,
  });
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));
  const dep = pick(f.departureId);
  const planSum = [f.advAmount, f.secAmount, f.finAmount].reduce((s, v) => s + (Number(money(v)) || 0), 0);
  const mismatch = f.price && planSum > 0 && Math.abs(planSum - Number(money(f.price))) > 0.5;

  async function save() {
    if (!f.departureId) return toast("Оберіть виїзд", true);
    for (const v of [f.price, f.advAmount, f.secAmount, f.finAmount, f.paidAmount]) if (!isMoney(v)) return toast("Суми - лише числа, наприклад 1590 або 1590.50", true);
    const part = (amount: string, due: string) => (amount || due ? { amount: amount ? Number(money(amount)) : null, due: due || null } : null);
    const paid = f.paidNow ? money(f.paidAmount || f.advAmount) : "";
    setBusy(true);
    try {
      await api(`/api/deals/${deal.id}/enroll`, { body: {
        departureId: f.departureId, firstName: f.firstName || null, lastName: f.lastName || null, birthDate: f.birthDate || null, phone: f.phone || null,
        passport: canPassport ? { series: f.series.toUpperCase(), number: f.number, validUntil: f.validUntil, fullNameLatin: f.latin.toUpperCase() } : null,
        priceEur: f.price ? money(f.price) : null,
        plan: { advance: part(money(f.advAmount), f.advDue), second: part(money(f.secAmount), f.secDue), final: part(money(f.finAmount), f.finDue) },
        advance: paid && Number(paid) > 0 ? { amountEur: paid, paidAt: f.paidAt || today(), account: f.account } : null,
      } });
      toast("Дані внесено - угода в «Продукт / Оплата»");
      onDone();
    } catch (e) { toast((e as ApiError).message, true); setBusy(false); }
  }

  const input = (k: keyof typeof f, label: string, extra: Record<string, unknown> = {}) => (
    <div className="field"><label className="label">{label}</label>
      <input className="input" value={String(f[k] ?? "")} onChange={(e) => set({ [k]: e.target.value } as Partial<typeof f>)} {...extra} /></div>
  );
  return (
    <div className="enroll">
      <div className="enroll-head"><b>Дані клієнта й оплата</b><span className="small muted">після збереження угода перейде в «Продукт / Оплата»</span></div>
      <div className="field"><label className="label">Виїзд</label>
        <select className="select" value={f.departureId} onChange={(e) => set({ departureId: e.target.value, ...plan0(e.target.value) })}>
          <option value="">— оберіть виїзд —</option>
          {list.map((d) => <option key={d.departure.id} value={d.departure.id}>{d.departure.title}{d.departure.seatLimit ? ` · вільно ${Math.max(0, d.departure.seatLimit - (d.booked ?? 0))}` : ""}</option>)}
        </select>
        {!deal.directionId && <div className="small muted">Показано всі майбутні виїзди. Оберіть напрямок угоди вище, щоб звузити список.</div>}
      </div>
      <div className="enroll-sec">Турист</div>
      <div className="grid-2" style={{ gap: 8 }}>
        {input("lastName", "Прізвище")}
        {input("firstName", "Імʼя")}
        {input("birthDate", "Дата народження", { type: "date" })}
        {input("phone", "Телефон", { inputMode: "tel", placeholder: "+380…" })}
      </div>
      {canPassport && <>
        <div className="enroll-sec">Паспорт <span className="muted" style={{ fontWeight: 400 }}>· зберігається зашифровано</span></div>
        <div className="grid-2" style={{ gap: 8 }}>
          {input("series", "Серія", { style: { textTransform: "uppercase" } })}
          {input("number", "Номер")}
          {input("validUntil", "Дійсний до", { type: "date" })}
          {input("latin", "ПІБ латиницею", { placeholder: "SURNAME NAME", style: { textTransform: "uppercase" } })}
        </div>
      </>}
      <div className="enroll-sec">Вартість і план оплат</div>
      {input("price", "Вартість туру, €", { inputMode: "decimal", placeholder: dep?.priceEur ? String(Number(dep.priceEur)) : "" })}
      <div className="plan-grid">
        <span className="small muted" />
        <span className="small muted">Сума, €</span>
        <span className="small muted">До дати</span>
        <span className="small">Аванс</span>
        <input className="input" inputMode="decimal" value={f.advAmount} onChange={(e) => set({ advAmount: e.target.value })} aria-label="Аванс, сума" />
        <input className="input" type="date" value={f.advDue} onChange={(e) => set({ advDue: e.target.value })} aria-label="Аванс, дата" />
        <span className="small">2-й платіж</span>
        <input className="input" inputMode="decimal" value={f.secAmount} onChange={(e) => set({ secAmount: e.target.value })} aria-label="2-й платіж, сума" placeholder="за потреби" />
        <input className="input" type="date" value={f.secDue} onChange={(e) => set({ secDue: e.target.value })} aria-label="2-й платіж, дата" />
        <span className="small">Фінал</span>
        <input className="input" inputMode="decimal" value={f.finAmount} onChange={(e) => set({ finAmount: e.target.value })} aria-label="Фінальний платіж, сума" />
        <input className="input" type="date" value={f.finDue} onChange={(e) => set({ finDue: e.target.value })} aria-label="Фінальний платіж, дата" />
      </div>
      {mismatch && <div className="small" style={{ color: "var(--accent2-active)" }}>Сума платежів {eur(planSum)} не дорівнює вартості туру</div>}
      <label className="enroll-check">
        <input type="checkbox" checked={f.paidNow} onChange={(e) => set({ paidNow: e.target.checked })} /> Аванс уже отримано
      </label>
      {f.paidNow && (
        <>
          <div className="grid-2" style={{ gap: 8 }}>
            {input("paidAmount", "Сума, €", { inputMode: "decimal", placeholder: f.advAmount })}
            {input("paidAt", "Дата", { type: "date" })}
          </div>
          <div className="field"><label className="label">Рахунок</label>
            <select className="select" value={f.account} onChange={(e) => set({ account: e.target.value })}>{ACCOUNTS.map((a) => <option key={a}>{a}</option>)}</select></div>
        </>
      )}
      <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 8 }}>
        <button className="btn btn-ghost" onClick={onClose} disabled={busy}>Скасувати</button>
        <button className="btn btn-primary" onClick={save} disabled={busy || !f.departureId}>{busy ? "Зберігаю…" : "Зберегти"}</button>
      </div>
    </div>
  );
}

/** Угода клієнта (після авансу): учасники, оплати, паспорт і документи - в одному блоці, що згортається */
function ClientDataBox({ deal, clientId, onChanged }: { deal: Deal; clientId: string; onChanged: () => void }) {
  const [open, setOpen] = useState(true);
  return (
    <div className="fold">
      <button className="fold-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span>Дані клієнта й оплата</span><span className="fold-chev" aria-hidden>{open ? "−" : "+"}</span>
      </button>
      {open && <div className="fold-body">
        <MembersBox dealId={deal.id} hasDeparture={!!deal.departureId} onChanged={onChanged} />
        <DocumentsBox clientId={clientId} dealId={deal.id} />
      </div>}
    </div>
  );
}

type Doc = { id: string; category: string; fileName: string | null; mime: string; sizeBytes: number; dealId: string | null; createdAt: string; author: string | null; url: string | null };
const DOC_CATEGORIES = ["Паспорт", "Договір", "Квитки", "Віза", "Страховка", "Інше"];

/** Документи й фото паспорта (запис 101): зберігаються в CRM у картці людини */
export function DocumentsBox({ clientId, dealId }: { clientId: string; dealId: string | null }) {
  const me = useMe();
  const canEdit = canDo(me, "clients", "edit");
  const { data, reload } = useData<Doc[]>(`/api/clients/${clientId}/documents`);
  const [category, setCategory] = useState("Паспорт");
  const [busy, setBusy] = useState(false);
  const cats = me.permissions.sensitive.passport ? DOC_CATEGORIES : DOC_CATEGORIES.filter((c) => c !== "Паспорт");
  async function upload(files: FileList | null) {
    if (!files?.length) return;
    const fd = new FormData();
    fd.set("category", cats.includes(category) ? category : cats[0]!);
    if (dealId) fd.set("dealId", dealId);
    for (const f of Array.from(files)) fd.append("files", f);
    setBusy(true);
    try {
      const r = await fetch(`/api/clients/${clientId}/documents`, { method: "POST", body: fd });
      if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: { message?: string } }).error?.message ?? "Не вдалося завантажити");
      toast("Документ збережено"); reload();
    } catch (e) { toast((e as Error).message, true); }
    finally { setBusy(false); }
  }
  async function remove(d: Doc) {
    if (!(await askConfirm({ title: "Видалити документ?", text: `«${d.fileName ?? d.category}» зникне з картки клієнта.`, ok: "Видалити" }))) return;
    try { await api(`/api/documents/${d.id}`, { method: "DELETE" }); reload(); } catch (e) { toast((e as ApiError).message, true); }
  }
  return (
    <div className="docs">
      <div className="label" style={{ marginBottom: 6 }}>Документи{data?.length ? ` · ${data.length}` : ""}</div>
      {data?.map((d) => (
        <div key={d.id} className="doc-row">
          <span className="pill">{d.category}</span>
          {d.url ? <a className="ellipsis link-accent small" href={d.url} target="_blank" rel="noreferrer">{d.fileName ?? "файл"}</a> : <span className="ellipsis small muted">{d.fileName}</span>}
          <span className="small muted" style={{ marginLeft: "auto", whiteSpace: "nowrap" }}>{new Date(d.createdAt).toLocaleDateString("uk-UA")}</span>
          {canEdit && <button className="icon-btn" aria-label="Видалити документ" title="Видалити" onClick={() => remove(d)}>×</button>}
        </div>
      ))}
      {data && !data.length && <div className="small muted">Фото паспорта, договір, квитки - додайте файлом.</div>}
      {canEdit && (
        <div className="doc-add">
          <select className="select" value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Тип документа">{cats.map((c) => <option key={c}>{c}</option>)}</select>
          <label className={`btn btn-sm${busy ? " disabled" : ""}`}>
            {busy ? "Завантаження…" : "+ Файл"}
            <input type="file" multiple hidden accept="image/*,.pdf,.doc,.docx,.xls,.xlsx" disabled={busy} onChange={(e) => { upload(e.target.files); e.target.value = ""; }} />
          </label>
        </div>
      )}
    </div>
  );
}

/** Маркетинг угоди (запис 98): джерело, створено, перша відповідь, звідки прийшов (реклама з превʼю) */
export function DealMarketing({ deal, touchpoints }: { deal: Deal; touchpoints: Touchpoint[] }) {
  const tps = touchpoints.filter((t) => t.dealId === deal.id);
  return (
    <div>
      <dl className="kv">
        <dt>Джерело</dt><dd><SourcePill type={deal.inquiryType} /> {deal.isRepeat && deal.inquiryType !== "repeat" && <span className="pill">Повторне</span>}</dd>
        <dt>Створено</dt><dd>{dateTime(deal.createdAt)}</dd>
        <dt>Перша відповідь</dt><dd>{deal.firstResponseAt ? dateTime(deal.firstResponseAt) : <span style={{ color: "var(--accent2-active)" }}>ще немає</span>}</dd>
      </dl>
      {tps.length > 0 && (
        <div style={{ marginTop: 12 }}>
          <div className="label">Звідки прийшов</div>
          {tps.map((t) => <TouchpointRow key={t.id} t={t} clientId={deal.clientId} />)}
        </div>
      )}
    </div>
  );
}
