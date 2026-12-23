"use client";
import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { api, ApiError } from "./api";
import { askConfirm, askText, Avatar, Empty, Icon, Modal, PlatformIcon, PlatformPill, toast } from "./components";
import { InlineSelect, InlineText } from "./Inline";
import { ClientDealPanel, DealMarketing } from "./ClientDealPanel";
import { AcquisitionCard } from "./MarketingPanel";
import { ClientGuides } from "./GuidesCard";
import { PreviewCard } from "./PreviewCard";
import { MergeModal } from "./MergeModal";
import { DupRow } from "./ClientsList";
import { DeleteDealModal } from "./DealsBoard";
import { dateTime, dayLabel, eur } from "./format";
import { INQUIRY, PLATFORM } from "./labels";
import { canDo, canExtra, useMe, useTabs } from "./Shell";
import type { ClientCard, Deal, Duplicate, Message, Passport, UserLite } from "./types";
import { emptySlots } from "../lib/quickFill";
import { QuickReplies } from "./QuickReplies";
import { useData, useRef0 } from "./useData";

type Conv = {
  conversation: { id: string; externalId: string; kind: "direct" | "group"; title: string | null; unreadCount: number; lastInboundAt: string | null; lastMessageAt: string | null };
  account: { id: string; name: string; platform: string; ownerUserId: string | null };
  username: string | null;
};
type FeedMsg = Message & { conversationId: string };
type Note = { id: string; conversationId: string | null; dealId: string | null; text: string; authorUserId: string | null; createdAt: string };
type FeedEvent = { id: string; at: string; kind: string; text: string; userId: string | null };
type Feed = { clientId: string; kommoLeads?: { leadId: string; url: string }[]; conversations: Conv[]; messages: FeedMsg[]; notes: Note[]; events: FeedEvent[] };
type TaskTemplate = { id: string; title: string; dueInMinutes: number | null };

const DAY = 24 * 3600 * 1000;
/** Вкладка «Коментарі»: усі коментарі людини під постами одного акаунта (запис 36) */
const isComments = (c?: Conv) => !!c?.conversation.externalId?.startsWith("comments:");
const WINDOW_24H = new Set(["instagram", "messenger"]);

/**
 * Робоче місце угоди (журнал правок, записи 1, 3, 4, 8, 9, 11, 19, 22-36):
 * зліва угода й дані клієнта (усе редагується прямо в полях), справа переписка з перемикачем каналів і «Уся переписка».
 */
export function ClientWorkspace({ id }: { id: string }) {
  const me = useMe();
  const tabs = useTabs();
  const params = useSearchParams();
  const [focusDeal, setFocusDeal] = useState<string | undefined>(params.get("deal") ?? undefined);
  const { data: card, reload, error } = useData<ClientCard>(`/api/clients/${id}`, 10000);
  const canEdit = canDo(me, "clients", "edit");
  const { data: dups, reload: reloadDups } = useData<Duplicate[]>(canEdit ? `/api/duplicates?clientId=${id}` : null);
  const users = useRef0<UserLite[]>("/api/users");
  const [mergeOpen, setMergeOpen] = useState(false);
  const [del, setDel] = useState<Deal | null>(null);
  const [excludeOpen, setExcludeOpen] = useState(false);

  const name = card?.client.displayName;
  useEffect(() => { if (name) tabs.rename(id, name); }, [id, name]); // eslint-disable-line react-hooks/exhaustive-deps

  if (error) return <div className="page"><Empty>{error}</Empty></div>;
  if (!card) return <div className="page muted">Завантаження…</div>;
  const c = card.client;
  const sold = card.deals.filter((d) => d.advancePaidAt || d.status === "won");
  const totalSold = sold.reduce((s, d) => s + Number(d.amountEur ?? 0), 0);
  const igs = card.identities.filter((i) => i.account.platform === "instagram" && i.identity.username);
  const extraMessengers = (c.customFields?.otherMessengers as string | undefined) ?? "";
  const avatar = c.avatarUrl ?? card.identities.find((i) => i.identity.avatarUrl)?.identity.avatarUrl ?? null;
  const currentDeal = card.deals.find((d) => d.id === focusDeal) ?? card.deals.find((d) => d.status === "open") ?? card.deals[0];
  /** Клієнт - людина з авансом (запис 33). Для ліда картка легка: без паспорта, дня народження й відгуків (запис 97) */
  const isClient = !!c.customerSince || card.deals.some((d) => !!d.advancePaidAt);

  async function addContact() {
    const v = await askText({ title: "Додати контакт", label: "Телефон або email", placeholder: "+380… або name@mail.com", ok: "Додати" });
    if (!v) return;
    const kind = v.includes("@") ? "email" : "phone";
    try {
      const r = await api<{ duplicates: string[] }>(`/api/clients/${c.id}/contacts`, { body: { kind, value: v } });
      toast(r.duplicates.length ? "Додано. Є схожі картки - перевірте підказки дублів" : "Контакт додано");
      reload(); reloadDups();
    } catch (e) { toast((e as ApiError).message, true); }
  }
  /** Зберегти поле клієнта з перевіркою, що його не змінив інший менеджер */
  const saveClient = (field: string) => async (value: string | null, prev: string | null) => {
    await api(`/api/clients/${c.id}`, { method: "PATCH", body: { patch: { [field]: value }, expected: { [field]: prev } } });
    reload();
  };
  const saveCustom = (key: string) => async (value: string | null) => {
    await api(`/api/clients/${c.id}`, { method: "PATCH", body: { patch: { customFields: { [key]: value ?? "" } }, expected: {} } });
    reload();
  };
  const savePassport = (key: keyof Passport) => async (value: string | null) => {
    await api(`/api/clients/${c.id}/passport`, { method: "PUT", body: { passport: { ...(card.passport ?? {}), [key]: value ?? "" } } });
    reload();
  };
  async function undo(mergeId: string, n: string) {
    if (!(await askConfirm({ title: "Розʼєднати картки?", text: `Картка «${n}» з її перепискою й угодами знову стане окремою.`, ok: "Розʼєднати" }))) return;
    try { await api(`/api/merges/${mergeId}/undo`, { method: "POST" }); toast("Обʼєднання скасовано"); reload(); }
    catch (e) { toast((e as ApiError).message, true); }
  }
  async function include() {
    if (!(await askConfirm({ title: "Повернути у воронку?", text: "Нові звернення знову створюватимуть угоди.", ok: "Повернути" }))) return;
    try { await api(`/api/clients/${c.id}/exclude`, { body: { on: false } }); toast("Клієнта повернуто у воронку"); reload(); }
    catch (e) { toast((e as ApiError).message, true); }
  }

  return (
    <div className="ws">
      <aside className="ws-left">
        <div className="ws-head">
          <Avatar name={c.displayName} src={avatar} size="lg" />
          <div style={{ flex: 1, minWidth: 0 }}>
            <input className="inline-input ws-name" style={{ marginLeft: -9 }} aria-label="Імʼя в CRM"
              key={c.displayName} defaultValue={c.displayName} disabled={!canEdit}
              onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
              onBlur={async (e) => {
                const v = e.target.value.trim();
                if (!v || v === c.displayName) { e.target.value = c.displayName; return; }
                try { await saveClient("displayName")(v, c.displayName); } catch (err) { toast((err as ApiError).message, true); e.target.value = c.displayName; reload(); }
              }} />
            <div className="small muted">
              {c.customerSince ? <>Клієнт з {new Date(c.customerSince).toLocaleDateString("uk-UA")}</> : <>Перший контакт {new Date(c.firstTouchAt ?? c.createdAt).toLocaleDateString("uk-UA")}</>}
              {totalSold > 0 && <> · куплено на {eur(totalSold)}</>}
            </div>
          </div>
        </div>
        {igs.length > 0 && (
          <div className="chips">
            {igs.map((i) => (
              <a key={i.identity.id} className="ig-btn" href={`https://instagram.com/${i.identity.username}`} target="_blank" rel="noreferrer" title="Відкрити профіль клієнта в Instagram">
                <Icon name="external" size={14} /> @{i.identity.username} · через {i.account.name}
              </a>
            ))}
          </div>
        )}
        {c.excludedAt && (
          <div className="excluded-banner">
            <b>Поза воронкою</b> з {new Date(c.excludedAt).toLocaleDateString("uk-UA")}{c.excludedReason ? ` · ${c.excludedReason}` : ""}.
          </div>
        )}

        {canEdit && dups && dups.length > 0 && (
          <div className="card">
            <h3 style={{ marginBottom: 4 }}>Схоже, це та сама людина</h3>
            {dups.map((d) => <DupRow key={d.id} d={d} onDone={() => { reloadDups(); reload(); }} />)}
          </div>
        )}

        <div className="card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <ClientDealPanel card={card} reload={reload} focusDealId={focusDeal} onFocusDeal={setFocusDeal} />
        </div>

        <div className="card">
          <div style={{ display: "flex", alignItems: "center", marginBottom: 6 }}>
            <h3 style={{ flex: 1 }}>Дані клієнта</h3>
            {canEdit && <button className="btn btn-sm" onClick={addContact}><Icon name="plus" size={16} /> Контакт</button>}
          </div>
          <InlineText label="Імʼя" value={c.firstName} save={saveClient("firstName")} disabled={!canEdit} />
          <InlineText label="Прізвище" value={c.lastName} save={saveClient("lastName")} disabled={!canEdit} />
          {isClient && <InlineText label="День народження" type="date" value={c.birthDate?.slice(0, 10) ?? null} save={saveClient("birthDate")} disabled={!canEdit} />}
          {isClient && <InlineSelect label="Відповідальний" value={c.responsibleUserId} save={saveClient("responsibleUserId")} disabled={!canEdit}
            options={(users ?? []).map((u) => ({ value: u.id, label: u.fullName }))} />}
          {card.contacts.map((k) => (
            <div key={k.id} className="inline-field"><span>{k.kind === "phone" ? "Телефон" : "Email"}</span><span className="ellipsis inline-value">{k.value}</span></div>
          ))}
          {card.contacts.length === 0 && c.primaryPhone && <div className="inline-field"><span>Телефон</span><span className="inline-value">{c.primaryPhone}</span></div>}
          <InlineText label="Інші месенджери" value={extraMessengers} save={saveCustom("otherMessengers")} disabled={!canEdit} placeholder="Viber, пошта…" />
          <InlineText label="Нотатки" multiline value={c.notes} save={saveClient("notes")} disabled={!canEdit} />
          <div className="inline-field" style={{ alignItems: "start" }}>
            <span style={{ paddingTop: 6 }}>Канали</span>
            <div style={{ display: "flex", flexDirection: "column", gap: 4, padding: "4px 8px" }}>
              {card.identities.map((i) => (
                <span key={i.identity.id} style={{ display: "flex", gap: 6, alignItems: "center" }}>
                  <PlatformPill platform={i.account.platform} />
                  <span className="small ellipsis" title={`через ${i.account.name}`}>{i.identity.username ? `@${i.identity.username}` : i.identity.displayName ?? i.identity.externalUserId}</span>
                </span>
              ))}
              {card.identities.length === 0 && <span className="muted">—</span>}
            </div>
          </div>
          {isClient && me.permissions.sensitive.passport && (
            <div style={{ marginTop: 10 }}>
              <div className="label" style={{ marginBottom: 2 }}>Паспорт</div>
              <InlineText label="Латиницею" value={card.passport?.fullNameLatin} save={savePassport("fullNameLatin")} disabled={!canEdit} placeholder="SURNAME NAME" />
              <InlineText label="Серія" value={card.passport?.series} save={savePassport("series")} disabled={!canEdit} normalize={(v) => v.toUpperCase()} />
              <InlineText label="Номер" value={card.passport?.number} save={savePassport("number")} disabled={!canEdit} />
              <InlineText label="Громадянство" value={card.passport?.nationality} save={savePassport("nationality")} disabled={!canEdit} />
              <InlineText label="Дата видачі" type="date" value={card.passport?.issuedAt} save={savePassport("issuedAt")} disabled={!canEdit} />
              <InlineText label="Дійсний до" type="date" value={card.passport?.validUntil} save={savePassport("validUntil")} disabled={!canEdit} />
              <InlineText label="Ким виданий" value={card.passport?.issuedBy} save={savePassport("issuedBy")} disabled={!canEdit} />
            </div>
          )}
        </div>

        {isClient && <ReviewsCard clientId={c.id} dealId={currentDeal?.id ?? null} canEdit={canEdit} />}

        <MarketingCard card={card} deal={currentDeal} analytics={canDo(me, "analytics")} onOpenDeal={setFocusDeal} />

        {card.merges.length > 0 && (
          <div className="card">
            <h3 style={{ marginBottom: 8 }}>Обʼєднані картки</h3>
            {card.merges.map((m) => (
              <div key={m.id} className="small" style={{ display: "flex", gap: 8, padding: "8px 0", alignItems: "center", borderTop: "1px solid var(--hairline-soft)" }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="ellipsis"><b>{m.mergedName}</b></div>
                  <div className="muted">{m.reason} · {dateTime(m.createdAt)}</div>
                </div>
                {canEdit && <button className="btn btn-sm btn-ghost" onClick={() => undo(m.id, m.mergedName)}>Розʼєднати</button>}
              </div>
            ))}
          </div>
        )}

        <div className="card">
          <h3 style={{ marginBottom: 10 }}>Дії з угодою</h3>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {canEdit && <button className="btn btn-sm" onClick={() => setMergeOpen(true)}><Icon name="merge" size={16} /> Підтягнути інший месенджер…</button>}
            {canExtra(me, "exclude_contacts") && (c.excludedAt
              ? <button className="btn btn-sm" onClick={include}>Повернути у воронку</button>
              : <button className="btn btn-sm" onClick={() => setExcludeOpen(true)}>Поза воронкою</button>)}
          </div>
        </div>

        {currentDeal && canDo(me, "deals", "delete") && (currentDeal.status !== "won" || canDo(me, "users", "edit")) && (
          <div className="danger-zone">
            <button className="btn btn-sm btn-ghost" style={{ color: "var(--error)" }} onClick={() => setDel(currentDeal)}>
              <Icon name="trash" size={14} /> Видалити угоду «{currentDeal.title}»
            </button>
          </div>
        )}
      </aside>

      <WorkspaceChat clientId={c.id} users={users ?? []} focusDealId={focusDeal ?? card.deals.find((d) => d.status === "open")?.id} onChanged={reload} />

      {mergeOpen && <MergeModal primary={c} onClose={() => setMergeOpen(false)} onDone={() => { setMergeOpen(false); reload(); }} />}
      {del && <DeleteDealModal dealId={del.id} title={del.title} onClose={() => setDel(null)} onDone={() => { setDel(null); setFocusDeal(undefined); reload(); }} />}
      {excludeOpen && <ExcludeModal clientId={c.id} name={c.displayName} onClose={() => setExcludeOpen(false)} onDone={() => { setExcludeOpen(false); reload(); }} />}
    </div>
  );
}

type Item =
  | { t: "msg"; at: number; m: FeedMsg }
  | { t: "note"; at: number; n: Note }
  | { t: "ev"; at: number; e: FeedEvent }
  | { t: "join"; at: number; who: string; key: string };

/** Права частина: канали, учасники, закріплені нотатки, хронологія, поле вводу з трьома режимами */
function WorkspaceChat({ clientId, users, focusDealId, onChanged }: { clientId: string; users: UserLite[]; focusDealId?: string; onChanged: () => void }) {
  const me = useMe();
  const [sel, setSel] = useState<string | null>(null); // null = «Уся переписка»
  const [picked, setPicked] = useState(false);
  const { data: feed, reload } = useData<Feed>(canDo(me, "chats", "view") ? `/api/clients/${clientId}/feed${sel ? `?conversation=${sel}` : ""}` : null, 3000, { stamped: true });
  const [typing, setTyping] = useState(false);
  const viewers = usePresence(focusDealId, clientId, typing);
  const convs = feed?.conversations ?? [];

  // За замовчуванням відкриваємо канал з останнім повідомленням (якщо він один - одразу його)
  useEffect(() => {
    if (!picked && feed && !sel && convs.length === 1) { setSel(convs[0]!.conversation.id); setPicked(true); }
  }, [feed, picked, sel, convs]);

  const convOf = useMemo(() => new Map(convs.map((c) => [c.conversation.id, c])), [convs]);
  const userName = (uid: string | null) => users.find((u) => u.id === uid)?.fullName ?? "Менеджер";
  const authorOf = (m: FeedMsg): string | null => {
    if (m.direction !== "out") return null;
    if (m.senderType === "user") return userName(m.senderUserId);
    if (m.senderType === "native_app") {
      const owner = convOf.get(m.conversationId)?.account.ownerUserId;
      return owner ? userName(owner) : null;
    }
    return null;
  };

  // Позначити прочитаним відкритий канал (або всі - в режимі «Уся переписка»)
  const unreadKey = convs.map((c) => `${c.conversation.id}:${c.conversation.unreadCount}`).join(",");
  useEffect(() => {
    const targets = convs.filter((c) => c.conversation.unreadCount > 0 && (!sel || c.conversation.id === sel));
    if (!targets.length) return;
    Promise.all(targets.map((c) => api(`/api/conversations/${c.conversation.id}/read`, { body: {} }))).then(() => reload()).catch(() => {});
  }, [unreadKey, sel]); // eslint-disable-line react-hooks/exhaustive-deps

  const { items, pinned, participants } = useMemo(() => {
    const items: Item[] = [];
    const pinned: Note[] = [];
    const participants = new Map<string, number>();
    if (!feed) return { items, pinned, participants };
    for (const m of feed.messages) {
      const at = new Date(m.sentAt).getTime();
      const who = authorOf(m);
      if (who && !participants.has(who)) {
        participants.set(who, at);
        items.push({ t: "join", at: at - 1, who, key: `j-${m.id}` });
      }
      items.push({ t: "msg", at, m });
    }
    for (const n of feed.notes) {
      if (sel && n.conversationId !== sel) pinned.push(n);
      else items.push({ t: "note", at: new Date(n.createdAt).getTime(), n });
    }
    for (const e of feed.events) items.push({ t: "ev", at: new Date(e.at).getTime(), e });
    items.sort((a, b) => a.at - b.at);
    return { items, pinned, participants };
  }, [feed, sel, users]); // eslint-disable-line react-hooks/exhaustive-deps

  const last = items.length ? `${items.length}:${items[items.length - 1]!.at}` : "";
  // Стрічка тримається за останнє повідомлення, поки людина сама не прогорнула вгору: картинки і поле відповіді довантажуються пізніше
  const list = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  useEffect(() => { atEnd.current = true; const el = list.current; if (el) el.scrollTop = el.scrollHeight; }, [last, sel]);
  useEffect(() => {
    const el = list.current;
    if (!el) return;
    const stick = () => { if (atEnd.current) el.scrollTop = el.scrollHeight; };
    const onScroll = () => { atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60; };
    const ro = new ResizeObserver(stick);
    const mo = new MutationObserver(stick);
    ro.observe(el);
    mo.observe(el, { childList: true, subtree: true });
    el.addEventListener("load", stick, true);
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => { ro.disconnect(); mo.disconnect(); el.removeEventListener("load", stick, true); el.removeEventListener("scroll", onScroll); };
  }, []);

  if (!canDo(me, "chats", "view")) return <section className="ws-right"><Empty>Немає доступу до переписки</Empty></section>;

  let lastDay = "";
  const pick = (v: string | null) => { setSel(v); setPicked(true); };

  return (
    <section className="ws-right">
      <div className="ch-tabs" role="tablist" aria-label="Канали клієнта">
        <button className={`chip ${sel === null ? "active" : ""}`} onClick={() => pick(null)}>Уся переписка</button>
        {convs.map((c) => (
          <button key={c.conversation.id} className={`chip ${sel === c.conversation.id ? "active" : ""}`} onClick={() => pick(c.conversation.id)} title={c.conversation.title ?? undefined}>
            {sel !== c.conversation.id && <PlatformIcon platform={c.account.platform} size={14} />}
            <span>{isComments(c) ? "Коментарі" : PLATFORM[c.account.platform]?.name ?? c.account.platform}</span>
            <span style={{ opacity: .75, fontWeight: 400 }}>{c.account.name}</span>
            {c.conversation.unreadCount > 0 && <span className="unread">{c.conversation.unreadCount}</span>}
          </button>
        ))}
        {feed && convs.length === 0 && <span className="small muted">Діалогів ще немає</span>}
      </div>
      {viewers.length > 0 && (
        <div className="presence" role="status">
          <span className="dot" />
          {viewers.map((v) => `${v.name} ${v.typing ? "пише відповідь…" : "зараз дивиться"}`).join(" · ")}
        </div>
      )}
      {participants.size > 0 && (
        <div className="participants">
          В переписці брали участь: {[...participants.entries()].map(([n, at]) => `${n} (з ${new Date(at).toLocaleDateString("uk-UA")})`).join(", ")}
        </div>
      )}
      {pinned.length > 0 && (
        <div className="pinned" aria-label="Закріплені нотатки з інших каналів">
          {pinned.map((n) => <NoteView key={n.id} n={n} conv={n.conversationId ? convOf.get(n.conversationId) : undefined} author={userName(n.authorUserId)} onDeleted={reload} pinned />)}
        </div>
      )}
      <div className="messages" ref={list}>
        {feed === null && <Empty>Завантаження…</Empty>}
        {feed && convs.length === 0 && (feed.kommoLeads?.length ?? 0) > 0 && (
          <div className="empty">
            <div className="muted" style={{ marginBottom: 12 }}>Переписка цієї угоди лишилась у Kommo</div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "center" }}>
              {feed.kommoLeads!.map((k) => <a key={k.leadId} className="btn btn-sm" href={k.url} target="_blank" rel="noreferrer"><Icon name="external" size={14} /> Угода {k.leadId} у Kommo</a>)}
            </div>
          </div>
        )}
        {feed && items.length === 0 && !(convs.length === 0 && (feed.kommoLeads?.length ?? 0) > 0) && <Empty>Повідомлень ще немає</Empty>}
        {items.map((it) => {
          const day = dayLabel(new Date(it.at));
          const sep = day !== lastDay ? <div className="day-sep">{day}</div> : null;
          lastDay = day;
          let node: ReactNode;
          if (it.t === "join") node = <div className="sys join">Менеджер {it.who} підключився</div>;
          else if (it.t === "ev") node = <div className="sys">{it.e.text}{it.e.userId ? ` · ${userName(it.e.userId)}` : ""} · {timeOf(it.at)}</div>;
          else if (it.t === "note") node = <NoteView n={it.n} conv={it.n.conversationId ? convOf.get(it.n.conversationId) : undefined} author={userName(it.n.authorUserId)} onDeleted={reload} showChannel={!sel} />;
          else node = <MsgView m={it.m} author={authorOf(it.m)} conv={convOf.get(it.m.conversationId)} showChannel={!sel} onReplied={reload} />;
          return <Fragment key={it.t === "msg" ? it.m.id : it.t === "note" ? `n-${it.n.id}` : it.t === "ev" ? it.e.id : it.key}>{sep}{node}</Fragment>;
        })}
      </div>
      <Composer clientId={clientId} convs={convs} sel={sel} users={users} dealId={focusDealId} onSent={() => { reload(); onChanged(); }} onTyping={setTyping} />
    </section>
  );
}

const timeOf = (at: number | string) => new Date(at).toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit" });

/** «Я тут»: кожні 5 секунд повідомляємо, яку угоду відкрито і чи набираємо відповідь; бачимо інших (запис 31) */
function usePresence(dealId: string | undefined, clientId: string, typing: boolean) {
  const [viewers, setViewers] = useState<{ userId: string; name: string; typing: boolean }[]>([]);
  const typingRef = useRef(typing);
  typingRef.current = typing;
  useEffect(() => {
    if (!dealId) return;
    let alive = true;
    const ping = () => api<{ userId: string; name: string; typing: boolean }[]>("/api/presence", { body: { dealId, clientId, typing: typingRef.current } })
      .then((r) => alive && setViewers(r)).catch(() => {});
    ping();
    const t = setInterval(() => { if (document.visibilityState === "visible") ping(); }, 5000);
    return () => { alive = false; clearInterval(t); api("/api/presence", { body: { dealId: null, clientId: null } }).catch(() => {}); };
  }, [dealId, clientId]);
  useEffect(() => { if (dealId) api("/api/presence", { body: { dealId, clientId, typing } }).catch(() => {}); }, [typing]); // eslint-disable-line react-hooks/exhaustive-deps
  return viewers;
}

function CommentView({ m, onReplied }: { m: FeedMsg; onReplied: () => void }) {
  const me = useMe();
  const meta = (m.meta ?? {}) as Record<string, string | boolean | null>;
  const canSend = canDo(me, "chats", "create");
  const privateUsed = !!meta.privateReplyAt;
  const privateExpired = Date.now() - new Date(m.sentAt).getTime() > 7 * DAY;
  async function reply(mode: "public" | "private") {
    const text = await askText({
      title: mode === "public" ? "Відповісти під коментарем" : "Написати в особисті",
      text: mode === "public" ? "Відповідь побачать усі під постом." : "Повідомлення прийде клієнту в Direct. Instagram дозволяє лише одне таке повідомлення на коментар, протягом 7 днів.",
      label: "Текст", multiline: true, ok: "Відправити",
    });
    if (!text) return;
    try {
      await api("/api/comments/reply", { body: { messageId: m.id, mode, text, idempotencyKey: crypto.randomUUID() } });
      toast(mode === "public" ? "Відповідь опубліковано" : "Надіслано в особисті");
      onReplied();
    } catch (e) { toast((e as ApiError).message, true); }
  }
  return (
    <div className="msg">
      <PreviewCard previewKey={`msg:${m.id}`} head={meta.adTitle ? "Реклама" : "Пост"} sub={meta.adTitle ? String(meta.adTitle) : "коментар під цим постом"}
        caption={meta.postText ? String(meta.postText) : null} href={meta.permalink ? String(meta.permalink) : null} hrefLabel="Відкрити пост" />
      {m.text}
      <div className="msg-meta">Коментар{meta.isReply ? " (відповідь у гілці)" : ""} · {timeOf(m.sentAt)}</div>
      {canSend && (
        <div className="comment-actions">
          <button className="btn btn-sm" onClick={() => reply("public")}>Відповісти публічно</button>
          <button className="btn btn-sm" disabled={privateUsed || privateExpired} title={privateUsed ? "В особисті вже написали" : privateExpired ? "Минуло понад 7 днів" : undefined} onClick={() => reply("private")}>
            {privateUsed ? "В особисті вже написали" : "Написати в особисті"}
          </button>
        </div>
      )}
    </div>
  );
}

function MsgView({ m, author, conv, showChannel, onReplied }: { m: FeedMsg; author: string | null; conv?: Conv; showChannel: boolean; onReplied: () => void }) {
  if ((m.meta as Record<string, unknown> | null)?.type === "comment") return <CommentView m={m} onReplied={onReplied} />;
  const out = m.direction === "out";
  const cls = `msg ${out ? "out" : ""} ${m.senderType === "native_app" ? "native" : ""} ${m.senderType === "automation" ? "auto" : ""} ${m.deletedAt ? "deleted" : ""}`;
  const who = !out ? (conv?.conversation.kind === "group" ? m.senderName : null)
    : author ? `${author}${m.senderType === "native_app" ? " (з телефону)" : ""}` : m.senderType === "native_app" ? "з телефону" : m.senderType === "automation" ? "бот" : null;
  const ch = showChannel && conv ? `${isComments(conv) ? "Коментарі" : PLATFORM[conv.account.platform]?.name ?? conv.account.platform} · ${conv.account.name}` : null;
  const meta = (m.meta ?? {}) as Record<string, unknown>;
  const replyMode = meta.type === "comment_reply" ? meta.mode : null;
  if (meta.type === "reaction") {
    return <div className="msg-system">Клієнт поставив реакцію {String(meta.emoji ?? "")} {ch ? `· ${ch} ` : ""}· {timeOf(m.sentAt)}</div>;
  }
  const label = meta.story === "reply" ? "Відповідь на вашу історію" : meta.story === "mention" ? "Згадав вас в історії"
    : meta.share === "reel" ? "Поділився рілс" : meta.share === "post" ? "Поділився постом" : null;
  const reactions = (meta.reactions ?? {}) as Record<string, string>;
  // Пост, рілс або історія - картка як в Instagram (запис 119); відео лишається плеєром
  const igImage = m.attachments.find((a) => a.kind === "image" || a.kind === "sticker");
  const igCard = !!label && (!!igImage || typeof meta.shareUrl === "string" || m.attachments.length === 0);
  return (
    <div className={cls} style={m.senderType === "automation" ? { alignSelf: "flex-end" } : undefined}>
      {label && !igCard && <div className="msg-label">{label}</div>}
      {igCard && (
        <PreviewCard previewKey={igImage ? `att:${igImage.id}` : null} head={label!} shape={meta.story ? "story" : "square"}
          sub={meta.story === "reply" ? "відповідь клієнта нижче" : meta.share ? "переслав вам" : null}
          href={typeof meta.shareUrl === "string" ? meta.shareUrl : null}
          />
      )}
      {m.attachments.filter((a) => !igCard || a.id !== igImage?.id).map((a) => <AttachmentView key={a.id} a={a} story={!!meta.story} />)}
      {Array.isArray(meta.media) && (meta.media as string[]).map((k, i) => <div key={i} className="small" style={{ opacity: .8 }}><Icon name="clip" size={12} /> {ARCHIVE_MEDIA[k] ?? "Файл"} з архіву</div>)}
      {m.text}
      {typeof meta.shareUrl === "string" && !igCard && <div><a className="link-accent small" href={meta.shareUrl} target="_blank" rel="noreferrer">Відкрити в Instagram</a></div>}
      {(reactions.client || reactions.us) && (
        <div className="msg-reactions">{reactions.client && <span title="Реакція клієнта">{reactions.client}</span>}{reactions.us && <span title="Наша реакція">{reactions.us}</span>}</div>
      )}
      <div className="msg-meta">
        {[ch, replyMode ? (replyMode === "public" ? "відповідь під коментарем" : "в особисті з коментаря") : null, who, timeOf(m.sentAt)].filter(Boolean).join(" · ")}
        {m.editedAt ? " · змінено" : ""}{m.deletedAt ? (out ? " · видалено" : " · видалено клієнтом") : ""}
        {out && !m.deletedAt && conv?.account.platform === "telegram" && <MsgActions m={m} onDone={onReplied} />}
      </div>
    </div>
  );
}

/** Змінити / видалити наше повідомлення в Telegram прямо з CRM (запис 57) */
function MsgActions({ m, onDone }: { m: FeedMsg; onDone: () => void }) {
  async function edit() {
    const text = await askText({ title: "Змінити повідомлення", initial: m.text ?? "", ok: "Зберегти", multiline: true });
    if (!text || text === m.text) return;
    try { await api(`/api/messages/${m.id}`, { method: "PATCH", body: { text } }); toast("Змінено і в Telegram"); onDone(); }
    catch (e) { toast((e as ApiError).message, true); }
  }
  async function remove() {
    if (!(await askConfirm({ title: "Видалити повідомлення для всіх?", text: "Воно зникне і в Telegram у клієнта.", ok: "Видалити", danger: true }))) return;
    try { await api(`/api/messages/${m.id}`, { method: "DELETE" }); toast("Видалено і в Telegram"); onDone(); }
    catch (e) { toast((e as ApiError).message, true); }
  }
  return (
    <span className="msg-actions">
      <button onClick={edit}>змінити</button>
      <button onClick={remove}>видалити</button>
    </span>
  );
}

const ARCHIVE_MEDIA: Record<string, string> = { photo: "Фото", video: "Відео", audio: "Голосове", gif: "GIF", file: "Файл", sticker: "Стікер" };

/**
 * Вкладення показується на льоту з Zernio/Unipile і в CRM не зберігається (запис 37).
 * Якщо посередник файл уже не віддає (історії Instagram живуть добу) - лишається підпис.
 */
function AttachmentView({ a, story }: { a: FeedMsg["attachments"][number]; story: boolean }) {
  const [failed, setFailed] = useState(false);
  const src = `/api/media/${a.id}`;
  const name = a.fileName ?? (a.kind === "image" ? "Фото" : a.kind === "audio" ? "Голосове" : a.kind === "video" ? "Відео" : a.kind === "sticker" ? "Стікер" : "Файл");
  if (a.status === "failed" || failed) return <div className="small" style={{ opacity: .8 }}><Icon name="clip" size={12} /> {story ? "Історія вже недоступна" : name}</div>;
  if (a.kind === "image" || a.kind === "sticker") {
    return <a href={src} target="_blank" rel="noreferrer"><img className={`msg-media ${a.kind === "sticker" ? "sticker" : ""}`} src={src} alt={name} loading="lazy" onError={() => setFailed(true)} /></a>;
  }
  if (a.kind === "video") return <video className="msg-media" src={src} controls preload="none" onError={() => setFailed(true)} />;
  if (a.kind === "audio") return <audio className="msg-audio" src={src} controls preload="none" onError={() => setFailed(true)} />;
  return <a className="small link-accent" href={src} target="_blank" rel="noreferrer"><Icon name="clip" size={12} /> {name}</a>;
}

function NoteView({ n, conv, author, onDeleted, pinned, showChannel }: { n: Note; conv?: Conv; author: string; onDeleted: () => void; pinned?: boolean; showChannel?: boolean }) {
  const me = useMe();
  const canDel = n.authorUserId === me.id || canDo(me, "users", "edit");
  const where = conv ? `${PLATFORM[conv.account.platform]?.name ?? ""} · ${conv.account.name}` : "увесь клієнт";
  async function remove() {
    if (!(await askConfirm({ title: "Видалити нотатку?", ok: "Видалити", danger: true }))) return;
    try { await api(`/api/notes/${n.id}`, { method: "DELETE" }); onDeleted(); }
    catch (e) { toast((e as ApiError).message, true); }
  }
  return (
    <div className="note">
      <div style={{ display: "flex", gap: 6, alignItems: "flex-start" }}>
        <Icon name={pinned ? "pin" : "note"} size={14} />
        <div style={{ flex: 1 }}>{n.text}</div>
        {canDel && <button className="icon-btn xs" aria-label="Видалити нотатку" onClick={remove}><Icon name="trash" size={13} /></button>}
      </div>
      <div className="msg-meta">Нотатка · {author}{pinned || showChannel ? ` · ${where}` : ""} · {dateTime(n.createdAt)}</div>
    </div>
  );
}

type Mode = "msg" | "note" | "task";

function Composer({ clientId, convs, sel, users, dealId, onSent, onTyping }: { clientId: string; convs: Conv[]; sel: string | null; users: UserLite[]; dealId?: string; onSent: () => void; onTyping: (t: boolean) => void }) {
  const me = useMe();
  const templates = useRef0<TaskTemplate[]>("/api/task-templates");
  const [mode, setMode] = useState<Mode>("msg");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [target, setTarget] = useState<string>("");
  const [tpl, setTpl] = useState("");
  const [due, setDue] = useState("");
  const [assignee, setAssignee] = useState(me.id);
  const [file, setFile] = useState<File | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const [quick, setQuick] = useState(false);

  // Куди піде повідомлення: вибраний канал або (в «Уся переписка») - вибраний вручну, інакше канал з останнім вхідним
  const directs = convs.filter((c) => (c.conversation.kind === "direct" || c.account.platform === "telegram") && !isComments(c));
  useEffect(() => { onTyping(!!text.trim()); }, [!!text.trim()]); // eslint-disable-line react-hooks/exhaustive-deps
  const lastIn = [...directs].sort((a, b) => (b.conversation.lastInboundAt ?? "").localeCompare(a.conversation.lastInboundAt ?? ""))[0];
  const convId = sel ?? (target || lastIn?.conversation.id || "");
  const conv = convs.find((c) => c.conversation.id === convId);
  const block = isComments(conv) ? "На коментарі відповідайте кнопками під коментарем: публічно або в особисті." : sendBlock(conv);
  const canSend = canDo(me, "chats", "create");
  const msgOff = !canSend || !conv || !!block;

  async function submit() {
    const t = text.trim();
    if (busy) return;
    setBusy(true);
    try {
      const empty = mode === "msg" ? emptySlots(t) : [];
      if (empty.length) return toast(`Заповніть у тексті: ${empty.join(", ")}`, true);
      if (mode === "msg" && file) {
        if (msgOff) return;
        // Файл іде одразу через посередника і в CRM не зберігається (запис 64)
        const fd = new FormData();
        fd.set("file", file); fd.set("caption", t); fd.set("idempotencyKey", crypto.randomUUID());
        const r = await fetch(`/api/conversations/${convId}/files`, { method: "POST", body: fd });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new ApiError(j.error ?? "error", j.message ?? "Файл не відправився", r.status);
        toast("Файл відправлено"); setFile(null);
      } else if (mode === "msg") {
        if (!t || msgOff) return;
        const ob = await api<{ status: string }>(`/api/conversations/${convId}/messages`, { body: { text: t, idempotencyKey: crypto.randomUUID() } });
        if (ob.status === "failed") toast("Не вдалося відправити. Повідомлення в розділі «Проблеми»", true);
      } else if (mode === "note") {
        if (!t) return;
        await api(`/api/clients/${clientId}/notes`, { body: { text: t, conversationId: sel, dealId: dealId ?? null } });
        toast(sel ? "Нотатку додано до каналу" : "Нотатку додано до клієнта");
      } else {
        if (!t) return;
        await api(`/api/tasks`, { body: { title: t, dueAt: due ? new Date(due).toISOString() : null, assigneeUserId: assignee || null, clientId, dealId: dealId ?? null } });
        toast("Задачу поставлено"); setTpl(""); setDue("");
      }
      setText(""); onSent();
    } catch (e) { toast((e as ApiError).message, true); }
    finally { setBusy(false); }
  }

  function applyTemplate(id: string) {
    setTpl(id);
    const t = templates?.find((x) => x.id === id);
    if (!t) return;
    setText(t.title);
    if (t.dueInMinutes != null) setDue(toLocalInput(new Date(Date.now() + t.dueInMinutes * 60000)));
  }

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && mode !== "task") { e.preventDefault(); void submit(); }
  }

  const igUser = conv?.account.platform === "instagram" ? conv.username : null;

  return (
    <div className="composer-box">
      <div className="mode-tabs" role="tablist" aria-label="Що написати">
        <button className={`chip ${mode === "msg" ? "active" : ""}`} onClick={() => setMode("msg")}>Повідомлення</button>
        <button className={`chip ${mode === "note" ? "active" : ""}`} onClick={() => setMode("note")}>Нотатка</button>
        {canDo(me, "tasks", "create") && <button className={`chip ${mode === "task" ? "active" : ""}`} onClick={() => setMode("task")}>Задача</button>}
        {mode === "msg" && canSend && <button className={`chip quick-toggle ${quick ? "active" : ""}`} aria-expanded={quick} onClick={() => setQuick(!quick)}>Швидкі відповіді</button>}
      </div>
      {mode === "msg" && canSend && quick && (
        <QuickReplies clientId={clientId} dealId={dealId} onInsert={msgOff ? null : (v) => { setText(text.trim() ? `${text.trimEnd()}\n${v}` : v); setQuick(false); setTimeout(() => textRef.current?.focus(), 0); }} />
      )}
      {/* Куди піде відповідь - окремим рядком, щоб перемикач не зсував поле вводу (запис 25) */}
      {mode === "msg" && !sel && directs.length > 0 && (
        <div className="composer-target">
          <span>Відповідь піде в:</span>
          {directs.length > 1 ? (
            <select className="select sm auto" value={convId} onChange={(e) => setTarget(e.target.value)} aria-label="Канал для відповіді">
              {directs.map((c) => <option key={c.conversation.id} value={c.conversation.id}>{PLATFORM[c.account.platform]?.name} · {c.account.name}</option>)}
            </select>
          ) : conv && <b style={{ color: "var(--ink)" }}>{PLATFORM[conv.account.platform]?.name} · {conv.account.name}</b>}
        </div>
      )}
      {mode === "task" && (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <select className="select" style={{ flex: "1 1 160px" }} value={tpl} onChange={(e) => applyTemplate(e.target.value)} aria-label="Шаблон задачі">
            <option value="">Шаблон задачі…</option>
            {templates?.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
          </select>
          <input className="input" style={{ flex: "1 1 160px" }} type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} aria-label="Термін" />
          <select className="select" style={{ flex: "1 1 140px" }} value={assignee} onChange={(e) => setAssignee(e.target.value)} aria-label="Виконавець">
            {users.map((u) => <option key={u.id} value={u.id}>{u.fullName}</option>)}
          </select>
        </div>
      )}
      {mode === "msg" && msgOff ? (
        <div className="composer muted" style={{ alignItems: "center", minHeight: "var(--h)" }}>
          <span style={{ flex: 1 }}>{!canSend ? "Немає права надсилати повідомлення." : !conv ? "У клієнта ще немає каналу для відповіді." : block}</span>
          {igUser && <a className="btn btn-sm" href={`https://instagram.com/${igUser}`} target="_blank" rel="noreferrer"><Icon name="external" size={14} /> Відкрити в Instagram</a>}
        </div>
      ) : (
        <div className={`composer ${mode === "note" ? "note-mode" : ""}`}>
          {mode === "msg" && (
            <>
              <input ref={fileRef} type="file" hidden accept=".pdf,.doc,.docx,.xls,.xlsx,.jpg,.jpeg,.png,.heic,.webp,.mp4,.mov,image/*,video/*,application/pdf"
                onChange={(e) => { const f = e.target.files?.[0] ?? null; if (f && f.size > 20 * 1024 * 1024) toast("Файл завеликий (до 20 МБ)", true); else setFile(f); e.target.value = ""; }} />
              <button className="attach" onClick={() => fileRef.current?.click()} aria-label="Прикріпити файл" title={conv?.account.platform === "telegram" ? "Документ, фото або відео" : "Фото або файл (до 4,5 МБ)"}>
                <Icon name="clip" size={18} />
              </button>
            </>
          )}
          {mode === "msg" && file && (
            <span className="file-chip" title={file.name}>
              <span className="ellipsis">{file.name}</span><span className="muted" style={{ whiteSpace: "nowrap" }}>{file.size < 1048576 ? `${Math.max(1, Math.round(file.size / 1024))} КБ` : `${(file.size / 1048576).toFixed(1)} МБ`}</span>
              <button className="link-muted" onClick={() => setFile(null)} aria-label="Прибрати файл">×</button>
            </span>
          )}
          <textarea ref={textRef} rows={mode === "task" ? 2 : Math.min(6, Math.max(1, text.split("\n").length, Math.ceil(text.length / 90)))} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey}
            placeholder={mode === "msg" ? (file ? "Підпис до файлу (необовʼязково)…" : "Повідомлення…") : mode === "note" ? "Нотатка (бачать лише менеджери)…" : "Що зробити…"}
            title={mode === "task" ? undefined : "Enter - відправити, Shift+Enter - новий рядок"} />
          <button className="send" onClick={submit} disabled={(!text.trim() && !(mode === "msg" && file)) || busy} aria-label={mode === "msg" ? "Відправити" : "Зберегти"}>
            <Icon name={mode === "msg" ? "send" : mode === "note" ? "note" : "check"} size={18} />
          </button>
        </div>
      )}
    </div>
  );
}

/** Чому не можна відповісти в цей канал (або null, якщо можна) */
function sendBlock(conv: Conv | undefined): string | null {
  if (!conv) return null;
  const p = conv.account.platform;
  if (p === "site" || p === "lead_form") return "Заявка з сайту: відповідайте клієнту в месенджері або дзвінком.";
  if (WINDOW_24H.has(p)) {
    const li = conv.conversation.lastInboundAt ? new Date(conv.conversation.lastInboundAt).getTime() : 0;
    if (Date.now() - li > DAY) return `Вікно 24 години закрите: клієнт писав ${li ? dateTime(new Date(li)) : "давно"}. Продовжіть у застосунку ${PLATFORM[p]?.name} або залиште нотатку чи задачу.`;
  }
  return null;
}

function toLocalInput(d: Date) {
  const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return z.toISOString().slice(0, 16);
}

function ExcludeModal({ clientId, name, onClose, onDone }: { clientId: string; name: string; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try { await api(`/api/clients/${clientId}/exclude`, { body: { on: true, reason: reason.trim() || null } }); toast("Позначено «Поза воронкою»"); onDone(); }
    catch (e) { toast((e as ApiError).message, true); setBusy(false); }
  }
  return (
    <Modal title={`«${name}» - поза воронкою?`} onClose={onClose}
      footer={<><button className="btn btn-ghost" onClick={onClose}>Скасувати</button><button className="btn btn-primary" disabled={busy} onClick={save}>Позначити</button></>}>
      <p className="small" style={{ marginBottom: 12 }}>
        Переписка й далі підтягуватиметься, але для цього клієнта не створюватимуться угоди, він зникне з доски, аналітики, дашборду, кластерів, автозадач і «Проблем».
        Знайти його можна пошуком у «Клієнтах» з фільтром «Поза воронкою». Зняти позначку можна тут же.
      </p>
      <div className="field"><label className="label">Причина (необовʼязково)</label>
        <input className="input" autoFocus placeholder="Наприклад: партнер, особистий контакт" value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
    </Modal>
  );
}

/**
 * Шлях клієнта (запис 94): мітки джерела більше не ставляться вручну - система сама фіксує кожен крок
 * (підписка, перехід з реклами, написав сам, менеджер написав першим, коментар, сайт) з датою і кампанією.
 */
/**
 * Маркетинг (запис 98): усе про походження людини в одному блоці, згорнутому за замовчуванням -
 * джерело, створено, перша відповідь, реклама з превʼю, шлях клієнта і вартість залучення.
 */
function MarketingCard({ card, deal, analytics, onOpenDeal }: { card: ClientCard; deal?: Deal; analytics: boolean; onOpenDeal: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const first = [...card.touchpoints].sort((a, b) => +new Date(a.occurredAt) - +new Date(b.occurredAt))[0];
  return (
    <div className="card">
      <div className="fold">
        <button className="fold-head" onClick={() => setOpen(!open)} aria-expanded={open}>
          <span>Маркетинг{!open && first ? <span className="small muted" style={{ fontWeight: 400 }}> · {INQUIRY[first.inquiryType] ?? first.inquiryType}, {new Date(first.occurredAt).toLocaleDateString("uk-UA")}</span> : null}</span>
          <span className="fold-chev" aria-hidden>{open ? "−" : "+"}</span>
        </button>
        {open && <div className="fold-body">
          {deal && <DealMarketing deal={deal} touchpoints={card.touchpoints} />}
          <JourneyCard card={card} onOpenDeal={onOpenDeal} />
          <ClientGuides clientId={card.client.id} />
          {analytics && <AcquisitionCard clientId={card.client.id} onOpenDeal={onOpenDeal} bare />}
        </div>}
      </div>
    </div>
  );
}

function JourneyCard({ card, onOpenDeal }: { card: ClientCard; onOpenDeal: (id: string) => void }) {
  const steps = [...card.touchpoints.map((t) => ({ at: t.occurredAt, t, k: null })), ...(card.kommo ?? []).map((k) => ({ at: k.createdAt, t: null, k }))]
    .sort((a, b) => +new Date(a.at) - +new Date(b.at));
  const dealTitle = (id: string | null) => card.deals.find((d) => d.id === id)?.title ?? null;
  return (
    <div>
      <div className="fold-sub">Шлях клієнта</div>
      {steps.length === 0 && <div className="small muted">Кроків ще немає</div>}
      <ol className="journey">
        {steps.map(({ t, k }) => {
          if (!t) return (
            <li key={`k${k!.id}`}>
              <span className="journey-dot" />
              <div style={{ minWidth: 0 }}>
                <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                  <b className="small">Kommo · {k!.pipeline.replace(/_/g, " ")}</b>
                  <span className="small muted">{new Date(k!.createdAt).toLocaleDateString("uk-UA")}</span>
                </div>
                {k!.status && <div className="small muted ellipsis" title={k!.status}>{k!.status}</div>}
              </div>
            </li>
          );
          const extra = [t.audience && t.audience !== "other" ? AUDIENCE_UA[t.audience] : null, t.campaignName, t.adTitle].filter(Boolean).join(" · ");
          return (
            <li key={t.id}>
              <span className="journey-dot" />
              <div style={{ minWidth: 0 }}>
                <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                  <b className="small">{INQUIRY[t.inquiryType] ?? t.inquiryType}</b>
                  <span className="small muted">{new Date(t.occurredAt).toLocaleDateString("uk-UA")}</span>
                </div>
                {extra && <div className="small muted ellipsis" title={extra}>{extra}</div>}
                {t.dealId && dealTitle(t.dealId) && <button className="link-accent small journey-deal" onClick={() => onOpenDeal(t.dealId!)}>{dealTitle(t.dealId)}</button>}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

const AUDIENCE_UA: Record<string, string> = { cold: "холодна аудиторія", retarget: "ретаргет", lookalike: "схожа аудиторія" };

type Review = { id: string; text: string | null; dealId: string | null; createdAt: string; author: string | null; files: { id: string; fileName: string | null; url: string }[] };

/**
 * Відгуки (запис 91): текст і скриншоти переписки чи сторіс. Скриншот можна вставити з буфера (Ctrl/Cmd+V у полі тексту)
 * або обрати файлом. Зберігаються в CRM.
 */
function ReviewsCard({ clientId, dealId, canEdit }: { clientId: string; dealId: string | null; canEdit: boolean }) {
  const { data: reviews, reload } = useData<Review[]>(`/api/clients/${clientId}/reviews`);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const previews = useMemo(() => files.map((f) => URL.createObjectURL(f)), [files]);
  useEffect(() => () => previews.forEach((u) => URL.revokeObjectURL(u)), [previews]);

  const addFiles = (list: FileList | File[]) => {
    const imgs = [...list].filter((f) => f.type.startsWith("image/"));
    if (imgs.length < [...list].length) toast("Додаються лише картинки (скриншоти)", true);
    setFiles((cur) => [...cur, ...imgs].slice(0, 10));
  };
  async function save() {
    if (!text.trim() && !files.length) return toast("Додайте текст відгуку або скриншот", true);
    setBusy(true);
    try {
      const fd = new FormData();
      fd.set("text", text);
      if (dealId) fd.set("dealId", dealId);
      files.forEach((f, i) => fd.append("files", f, f.name || `скриншот-${i + 1}.png`));
      const r = await fetch(`/api/clients/${clientId}/reviews`, { method: "POST", body: fd });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.message ?? "Не вдалося зберегти відгук");
      setText(""); setFiles([]); setOpen(false); toast("Відгук збережено"); reload();
    } catch (e) { toast((e as Error).message, true); }
    finally { setBusy(false); }
  }
  async function remove(id: string) {
    if (!(await askConfirm({ title: "Видалити відгук?", text: "Відгук і його скриншоти зникнуть з картки клієнта.", ok: "Видалити", danger: true }))) return;
    try { await api(`/api/reviews/${id}`, { method: "DELETE" }); reload(); } catch (e) { toast((e as ApiError).message, true); }
  }

  return (
    <div className="card">
      <div style={{ display: "flex", alignItems: "center", marginBottom: 6 }}>
        <h3 style={{ flex: 1 }}>Відгуки{reviews && reviews.length > 0 ? ` · ${reviews.length}` : ""}</h3>
        {canEdit && !open && <button className="btn btn-sm" onClick={() => setOpen(true)}><Icon name="plus" size={16} /> Відгук</button>}
      </div>
      {open && (
        <div className="review-form">
          <textarea className="textarea" rows={3} placeholder="Текст відгуку. Скриншот можна вставити сюди з буфера (Ctrl+V / Cmd+V)" value={text} autoFocus
            onChange={(e) => setText(e.target.value)}
            onPaste={(e) => { const imgs = [...e.clipboardData.files].filter((f) => f.type.startsWith("image/")); if (imgs.length) { e.preventDefault(); addFiles(imgs); } }} />
          {files.length > 0 && (
            <div className="review-thumbs">
              {previews.map((u, i) => (
                <div key={u} className="review-thumb">
                  <img src={u} alt="" />
                  <button className="icon-btn" aria-label="Прибрати скриншот" onClick={() => setFiles((cur) => cur.filter((_, j) => j !== i))}><Icon name="x" size={12} /></button>
                </div>
              ))}
            </div>
          )}
          <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ""; }} />
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button className="btn btn-sm" onClick={() => fileRef.current?.click()}><Icon name="clip" size={14} /> Скриншот</button>
            <span style={{ flex: 1 }} />
            <button className="btn btn-sm btn-ghost" onClick={() => { setOpen(false); setText(""); setFiles([]); }}>Скасувати</button>
            <button className="btn btn-sm btn-primary" disabled={busy} onClick={save}>{busy ? "Зберігаю…" : "Зберегти"}</button>
          </div>
        </div>
      )}
      {reviews && reviews.length === 0 && !open && <div className="small muted">Відгуків ще немає</div>}
      {reviews?.map((r) => (
        <div key={r.id} className="review">
          {r.text && <div className="review-text">{r.text}</div>}
          {r.files.length > 0 && (
            <div className="review-thumbs">
              {r.files.map((f) => <a key={f.id} className="review-thumb" href={f.url} target="_blank" rel="noreferrer" title="Відкрити повністю"><img src={f.url} alt={f.fileName ?? "скриншот"} loading="lazy" /></a>)}
            </div>
          )}
          <div className="small muted" style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <span style={{ flex: 1 }}>{new Date(r.createdAt).toLocaleDateString("uk-UA")}{r.author ? ` · ${r.author}` : ""}</span>
            {canEdit && <button className="btn btn-xs btn-ghost" onClick={() => remove(r.id)}>Видалити</button>}
          </div>
        </div>
      ))}
    </div>
  );
}
