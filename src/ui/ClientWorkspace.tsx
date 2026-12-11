"use client";
import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { api, ApiError } from "./api";
import { Avatar, Empty, Icon, Modal, PlatformPill, toast } from "./components";
import { ClientDealPanel } from "./ClientDealPanel";
import { EditClientModal, MergeModal } from "./ClientPage";
import { DupRow } from "./ClientsList";
import { DeleteDealModal } from "./DealsBoard";
import { dateTime, dayLabel, eur } from "./format";
import { PLATFORM } from "./labels";
import { canDo, canExtra, useMe, useTabs } from "./Shell";
import type { ClientCard, Deal, Duplicate, Message, Passport, UserLite } from "./types";
import { useData, useRef0 } from "./useData";

type Tag = { id: string; code: string; name: string; color: string | null; group: string | null };
type Conv = {
  conversation: { id: string; kind: "direct" | "group"; title: string | null; unreadCount: number; lastInboundAt: string | null; lastMessageAt: string | null };
  account: { id: string; name: string; platform: string; ownerUserId: string | null };
  username: string | null;
};
type FeedMsg = Message & { conversationId: string };
type Note = { id: string; conversationId: string | null; dealId: string | null; text: string; authorUserId: string | null; createdAt: string };
type FeedEvent = { id: string; at: string; kind: string; text: string; userId: string | null };
type Feed = { clientId: string; conversations: Conv[]; messages: FeedMsg[]; notes: Note[]; events: FeedEvent[] };
type TaskTemplate = { id: string; title: string; dueInMinutes: number | null };

const DAY = 24 * 3600 * 1000;
const WINDOW_24H = new Set(["instagram", "messenger"]);

/**
 * Робоче місце клієнта (журнал правок, записи 1, 3, 4, 8, 9, 11, 19):
 * зліва дані клієнта й угода, справа переписка з перемикачем каналів і режимом «Уся переписка».
 */
export function ClientWorkspace({ id }: { id: string }) {
  const me = useMe();
  const tabs = useTabs();
  const params = useSearchParams();
  const [focusDeal, setFocusDeal] = useState<string | undefined>(params.get("deal") ?? undefined);
  const { data: card, reload, error } = useData<ClientCard>(`/api/clients/${id}`, 15000);
  const canEdit = canDo(me, "clients", "edit");
  const { data: dups, reload: reloadDups } = useData<Duplicate[]>(canEdit ? `/api/duplicates?clientId=${id}` : null);
  const tags = useRef0<Tag[]>("/api/tags");
  const users = useRef0<UserLite[]>("/api/users");
  const [editing, setEditing] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [del, setDel] = useState<Deal | null>(null);
  const [excludeOpen, setExcludeOpen] = useState(false);
  const [passOpen, setPassOpen] = useState(false);

  const name = card?.client.displayName;
  useEffect(() => { if (name) tabs.rename(id, name); }, [id, name]); // eslint-disable-line react-hooks/exhaustive-deps

  if (error) return <div className="page"><Empty>{error}</Empty></div>;
  if (!card) return <div className="page muted">Завантаження…</div>;
  const c = card.client;
  const tagOn = new Set(card.tags.map((t) => t.code));
  const won = card.deals.filter((d) => d.status === "won");
  const totalWon = won.reduce((s, d) => s + Number(d.amountEur ?? 0), 0);
  const igs = card.identities.filter((i) => i.account.platform === "instagram" && i.identity.username);
  const extraMessengers = (c.customFields?.otherMessengers as string | undefined) ?? "";

  async function toggleTag(code: string) {
    try { await api(`/api/clients/${c.id}/tags`, { body: { tag: code, on: !tagOn.has(code) } }); reload(); }
    catch (e) { toast((e as ApiError).message, true); }
  }
  async function addContact() {
    const v = prompt("Телефон або email");
    if (!v?.trim()) return;
    const kind = v.includes("@") ? "email" : "phone";
    try {
      const r = await api<{ duplicates: string[] }>(`/api/clients/${c.id}/contacts`, { body: { kind, value: v.trim() } });
      toast(r.duplicates.length ? "Додано. Є схожі картки - перевірте підказки дублів" : "Контакт додано");
      reload(); reloadDups();
    } catch (e) { toast((e as ApiError).message, true); }
  }
  async function saveMessengers() {
    const v = prompt("Інші месенджери й пошта (через кому)", extraMessengers);
    if (v === null) return;
    try {
      await api(`/api/clients/${c.id}`, { method: "PATCH", body: { patch: { customFields: { otherMessengers: v.trim() } }, expected: {} } });
      reload();
    } catch (e) { toast((e as ApiError).message, true); }
  }
  async function undo(mergeId: string, n: string) {
    if (!confirm(`Розʼєднати картку «${n}»? Її переписка й угоди повернуться окремо.`)) return;
    try { await api(`/api/merges/${mergeId}/undo`, { method: "POST" }); toast("Обʼєднання скасовано"); reload(); }
    catch (e) { toast((e as ApiError).message, true); }
  }
  async function include() {
    if (!confirm("Повернути клієнта у воронку? Нові звернення знову створюватимуть угоди.")) return;
    try { await api(`/api/clients/${c.id}/exclude`, { body: { on: false } }); toast("Клієнта повернуто у воронку"); reload(); }
    catch (e) { toast((e as ApiError).message, true); }
  }

  return (
    <div className="ws">
      <aside className="ws-left">
        <div className="ws-head">
          <Avatar name={c.displayName} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <h2 className="ellipsis" style={{ fontSize: 18 }}>{c.displayName}</h2>
            <div className="small muted">
              Клієнт з {new Date(c.firstTouchAt ?? c.createdAt).toLocaleDateString("uk-UA")}
              {totalWon > 0 && <> · куплено на {eur(totalWon)}</>}
            </div>
          </div>
          {canEdit && <button className="icon-btn" title="Редагувати" aria-label="Редагувати" onClick={() => setEditing(true)}><Icon name="gear" size={18} /></button>}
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
            <div className="small muted">Угоди не створюються, клієнт не входить в аналітику й задачі.</div>
          </div>
        )}

        {canEdit && dups && dups.length > 0 && (
          <div className="card">
            <h3 style={{ marginBottom: 4 }}>Схоже, це та сама людина</h3>
            {dups.map((d) => <DupRow key={d.id} d={d} onDone={() => { reloadDups(); reload(); }} />)}
          </div>
        )}

        <div className="card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <ClientDealPanel clientId={c.id} hideClient focusDealId={focusDeal} onFocusDeal={setFocusDeal} onChanged={reload} onDeleteDeal={setDel} />
        </div>

        <div className="card">
          <div style={{ display: "flex", alignItems: "center", marginBottom: 10 }}>
            <h3 style={{ flex: 1 }}>Профіль</h3>
            {canEdit && <button className="btn btn-sm" onClick={addContact}><Icon name="plus" size={16} /> Контакт</button>}
          </div>
          <dl className="kv">
            <dt>Імʼя</dt><dd>{[c.firstName, c.lastName].filter(Boolean).join(" ") || <span className="muted">—</span>}</dd>
            {card.contacts.map((k) => <Fragment key={k.id}><dt>{k.kind === "phone" ? "Телефон" : "Email"}</dt><dd className="ellipsis">{k.value}</dd></Fragment>)}
            {card.contacts.length === 0 && <><dt>Телефон</dt><dd>{c.primaryPhone ?? <span className="muted">—</span>}</dd></>}
            <dt>Канали</dt>
            <dd style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              {card.identities.map((i) => (
                <span key={i.identity.id} style={{ display: "flex", gap: 6, alignItems: "center" }}>
                  <PlatformPill platform={i.account.platform} />
                  <span className="small ellipsis" title={`через ${i.account.name}`}>{i.identity.username ? `@${i.identity.username}` : i.identity.displayName ?? i.identity.externalUserId}</span>
                </span>
              ))}
              {card.identities.length === 0 && <span className="muted">—</span>}
            </dd>
            <dt>Інші месенджери</dt>
            <dd>{extraMessengers || <span className="muted">—</span>} {canEdit && <button className="btn btn-sm btn-ghost" onClick={saveMessengers}>змінити</button>}</dd>
            <dt>День народження</dt><dd>{c.birthDate ? new Date(c.birthDate).toLocaleDateString("uk-UA") : <span className="muted">—</span>}</dd>
            <dt>Перший контакт</dt><dd>{c.firstTouchAt ? dateTime(c.firstTouchAt) : <span className="muted">—</span>}</dd>
            <dt>Відповідальний</dt><dd>{users?.find((u) => u.id === c.responsibleUserId)?.fullName ?? "—"}</dd>
            <dt>Покупки</dt><dd>{won.length ? `${won.length} · ${eur(totalWon)}` : <span className="muted">ще немає</span>}</dd>
            {c.notes && <><dt>Нотатки</dt><dd style={{ whiteSpace: "pre-wrap" }}>{c.notes}</dd></>}
          </dl>
          {me.permissions.sensitive.passport && (
            <div style={{ marginTop: 12 }}>
              <div style={{ display: "flex", alignItems: "center" }}>
                <div className="label" style={{ flex: 1, margin: 0 }}>Паспорт</div>
                {canEdit && <button className="btn btn-sm btn-ghost" onClick={() => setPassOpen(true)}>{card.passport ? "Змінити" : "Додати"}</button>}
              </div>
              {card.passport ? (
                <dl className="kv small">
                  {card.passport.fullNameLatin && <><dt>Латиницею</dt><dd>{card.passport.fullNameLatin}</dd></>}
                  {card.passport.number && <><dt>Номер</dt><dd>{card.passport.number}</dd></>}
                  {card.passport.validUntil && <><dt>Дійсний до</dt><dd>{card.passport.validUntil}</dd></>}
                  {card.passport.nationality && <><dt>Громадянство</dt><dd>{card.passport.nationality}</dd></>}
                </dl>
              ) : <div className="small muted">Не внесено</div>}
            </div>
          )}
        </div>

        <div className="card">
          <h3 style={{ marginBottom: 10 }}>Мітки</h3>
          <div className="chips">
            {(tags ?? []).map((t) => (
              <button key={t.code} className={`chip ${tagOn.has(t.code) ? "active" : ""}`} disabled={!canEdit} onClick={() => toggleTag(t.code)}>{t.name}</button>
            ))}
          </div>
        </div>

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
          <h3 style={{ marginBottom: 10 }}>Дії з клієнтом</h3>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {canEdit && <button className="btn btn-sm" onClick={() => setMergeOpen(true)}><Icon name="merge" size={16} /> Обʼєднати з…</button>}
            {canExtra(me, "exclude_contacts") && (c.excludedAt
              ? <button className="btn btn-sm" onClick={include}>Повернути у воронку</button>
              : <button className="btn btn-sm" onClick={() => setExcludeOpen(true)}>Поза воронкою</button>)}
          </div>
        </div>
      </aside>

      <WorkspaceChat clientId={c.id} users={users ?? []} focusDealId={focusDeal ?? card.deals.find((d) => d.status === "open")?.id} onChanged={reload} />

      {editing && <EditClientModal c={c} users={users ?? []} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); reload(); }} />}
      {mergeOpen && <MergeModal primary={c} onClose={() => setMergeOpen(false)} onDone={() => { setMergeOpen(false); reload(); }} />}
      {del && <DeleteDealModal dealId={del.id} title={del.title} onClose={() => setDel(null)} onDone={() => { setDel(null); setFocusDeal(undefined); reload(); }} />}
      {excludeOpen && <ExcludeModal clientId={c.id} name={c.displayName} onClose={() => setExcludeOpen(false)} onDone={() => { setExcludeOpen(false); reload(); }} />}
      {passOpen && <PassportModal clientId={c.id} value={card.passport ?? null} onClose={() => setPassOpen(false)} onDone={() => { setPassOpen(false); reload(); }} />}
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
  const { data: feed, reload } = useData<Feed>(canDo(me, "chats", "view") ? `/api/clients/${clientId}/feed${sel ? `?conversation=${sel}` : ""}` : null, 4000);
  const bottom = useRef<HTMLDivElement>(null);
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
  useEffect(() => { bottom.current?.scrollIntoView({ block: "end" }); }, [last, sel]);

  if (!canDo(me, "chats", "view")) return <section className="ws-right"><Empty>Немає доступу до переписки</Empty></section>;

  let lastDay = "";
  const pick = (v: string | null) => { setSel(v); setPicked(true); };

  return (
    <section className="ws-right">
      <div className="ch-tabs" role="tablist" aria-label="Канали клієнта">
        <button className={`ch-tab ${sel === null ? "active" : ""}`} onClick={() => pick(null)}>Уся переписка</button>
        {convs.map((c) => (
          <button key={c.conversation.id} className={`ch-tab ${sel === c.conversation.id ? "active" : ""}`} onClick={() => pick(c.conversation.id)} title={c.conversation.title ?? undefined}>
            <span style={{ color: sel === c.conversation.id ? "#fff" : PLATFORM[c.account.platform]?.color }}>{PLATFORM[c.account.platform]?.name ?? c.account.platform}</span>
            <span style={{ opacity: .75 }}>· {c.account.name}</span>
            {c.conversation.unreadCount > 0 && <span className="unread">{c.conversation.unreadCount}</span>}
          </button>
        ))}
        {feed && convs.length === 0 && <span className="small muted">Діалогів ще немає</span>}
      </div>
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
      <div className="messages">
        {feed === null && <Empty>Завантаження…</Empty>}
        {feed && items.length === 0 && <Empty>Повідомлень ще немає</Empty>}
        {items.map((it) => {
          const day = dayLabel(new Date(it.at));
          const sep = day !== lastDay ? <div className="day-sep">{day}</div> : null;
          lastDay = day;
          let node: ReactNode;
          if (it.t === "join") node = <div className="sys join">Менеджер {it.who} підключився</div>;
          else if (it.t === "ev") node = <div className="sys">{it.e.text}{it.e.userId ? ` · ${userName(it.e.userId)}` : ""} · {timeOf(it.at)}</div>;
          else if (it.t === "note") node = <NoteView n={it.n} conv={it.n.conversationId ? convOf.get(it.n.conversationId) : undefined} author={userName(it.n.authorUserId)} onDeleted={reload} showChannel={!sel} />;
          else node = <MsgView m={it.m} author={authorOf(it.m)} conv={convOf.get(it.m.conversationId)} showChannel={!sel} />;
          return <Fragment key={it.t === "msg" ? it.m.id : it.t === "note" ? `n-${it.n.id}` : it.t === "ev" ? it.e.id : it.key}>{sep}{node}</Fragment>;
        })}
        <div ref={bottom} />
      </div>
      <Composer clientId={clientId} convs={convs} sel={sel} users={users} dealId={focusDealId} onSent={() => { reload(); onChanged(); }} />
    </section>
  );
}

const timeOf = (at: number | string) => new Date(at).toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit" });

function MsgView({ m, author, conv, showChannel }: { m: FeedMsg; author: string | null; conv?: Conv; showChannel: boolean }) {
  const out = m.direction === "out";
  const cls = `msg ${out ? "out" : ""} ${m.senderType === "native_app" ? "native" : ""} ${m.senderType === "automation" ? "auto" : ""} ${m.deletedAt ? "deleted" : ""}`;
  const who = !out ? (conv?.conversation.kind === "group" ? m.senderName : null)
    : author ? `${author}${m.senderType === "native_app" ? " (з телефону)" : ""}` : m.senderType === "native_app" ? "з телефону" : m.senderType === "automation" ? "бот" : null;
  const ch = showChannel && conv ? `${PLATFORM[conv.account.platform]?.name ?? conv.account.platform} · ${conv.account.name}` : null;
  return (
    <div className={cls} style={m.senderType === "automation" ? { alignSelf: "flex-end" } : undefined}>
      {m.text}
      {m.attachments.map((a) => <div key={a.id} className="small" style={{ opacity: .8 }}>📎 {a.fileName ?? (a.kind === "image" ? "Фото" : a.kind === "audio" ? "Голосове" : a.kind === "video" ? "Відео" : "Файл")}</div>)}
      <div className="msg-meta">
        {[ch, who, timeOf(m.sentAt)].filter(Boolean).join(" · ")}
        {m.editedAt ? " · змінено" : ""}{m.deletedAt ? " · видалено клієнтом" : ""}
      </div>
    </div>
  );
}

function NoteView({ n, conv, author, onDeleted, pinned, showChannel }: { n: Note; conv?: Conv; author: string; onDeleted: () => void; pinned?: boolean; showChannel?: boolean }) {
  const me = useMe();
  const canDel = n.authorUserId === me.id || canDo(me, "users", "edit");
  const where = conv ? `${PLATFORM[conv.account.platform]?.name ?? ""} · ${conv.account.name}` : "увесь клієнт";
  async function remove() {
    if (!confirm("Видалити нотатку?")) return;
    try { await api(`/api/notes/${n.id}`, { method: "DELETE" }); onDeleted(); }
    catch (e) { toast((e as ApiError).message, true); }
  }
  return (
    <div className="note">
      <div style={{ display: "flex", gap: 6, alignItems: "flex-start" }}>
        <Icon name={pinned ? "pin" : "note"} size={14} />
        <div style={{ flex: 1 }}>{n.text}</div>
        {canDel && <button className="icon-btn" style={{ width: 22, height: 22 }} aria-label="Видалити нотатку" onClick={remove}><Icon name="trash" size={13} /></button>}
      </div>
      <div className="msg-meta">Нотатка · {author}{pinned || showChannel ? ` · ${where}` : ""} · {dateTime(n.createdAt)}</div>
    </div>
  );
}

type Mode = "msg" | "note" | "task";

function Composer({ clientId, convs, sel, users, dealId, onSent }: { clientId: string; convs: Conv[]; sel: string | null; users: UserLite[]; dealId?: string; onSent: () => void }) {
  const me = useMe();
  const templates = useRef0<TaskTemplate[]>("/api/task-templates");
  const [mode, setMode] = useState<Mode>("msg");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [target, setTarget] = useState<string>("");
  const [tpl, setTpl] = useState("");
  const [due, setDue] = useState("");
  const [assignee, setAssignee] = useState(me.id);

  // Куди піде повідомлення: вибраний канал або (в «Уся переписка») - вибраний вручну, інакше канал з останнім вхідним
  const directs = convs.filter((c) => c.conversation.kind === "direct" || c.account.platform === "telegram");
  const lastIn = [...directs].sort((a, b) => (b.conversation.lastInboundAt ?? "").localeCompare(a.conversation.lastInboundAt ?? ""))[0];
  const convId = sel ?? (target || lastIn?.conversation.id || "");
  const conv = convs.find((c) => c.conversation.id === convId);
  const block = sendBlock(conv);
  const canSend = canDo(me, "chats", "create");
  const msgOff = !canSend || !conv || !!block;

  async function submit() {
    const t = text.trim();
    if (busy) return;
    setBusy(true);
    try {
      if (mode === "msg") {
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
    if (e.key === "Enter" && !e.shiftKey && mode !== "task") { e.preventDefault(); submit(); }
  }

  const igUser = conv?.account.platform === "instagram" ? conv.username : null;

  return (
    <div className="composer-box">
      <div className="mode-tabs" role="tablist" aria-label="Що написати">
        <button className={`chip ${mode === "msg" ? "active" : ""}`} onClick={() => setMode("msg")}>Повідомлення</button>
        <button className={`chip ${mode === "note" ? "active" : ""}`} onClick={() => setMode("note")}>Нотатка</button>
        {canDo(me, "tasks", "create") && <button className={`chip ${mode === "task" ? "active" : ""}`} onClick={() => setMode("task")}>Задача</button>}
        {mode === "msg" && !sel && directs.length > 1 && (
          <select className="select" style={{ width: "auto", height: 30, fontSize: 13 }} value={convId} onChange={(e) => setTarget(e.target.value)} aria-label="Канал для відповіді">
            {directs.map((c) => <option key={c.conversation.id} value={c.conversation.id}>{PLATFORM[c.account.platform]?.name} · {c.account.name}</option>)}
          </select>
        )}
        {mode === "msg" && !sel && conv && directs.length <= 1 && <span className="hint">Відповідь піде в {PLATFORM[conv.account.platform]?.name} · {conv.account.name}</span>}
        {mode === "note" && <span className="hint">{sel ? "Нотатку видно в цьому каналі і закріпленою в інших" : "Нотатка про клієнта, закріплена в усіх каналах"}</span>}
      </div>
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
        <div className="composer small muted" style={{ alignItems: "center", gap: 10 }}>
          <span style={{ flex: 1 }}>{!canSend ? "Немає права надсилати повідомлення." : !conv ? "У клієнта ще немає каналу для відповіді." : block}</span>
          {igUser && <a className="btn btn-sm" href={`https://instagram.com/${igUser}`} target="_blank" rel="noreferrer"><Icon name="external" size={14} /> Відкрити в Instagram</a>}
          <button className="btn btn-sm" onClick={() => setMode("note")}>Нотатка</button>
        </div>
      ) : (
        <div className={`composer ${mode === "note" ? "note-mode" : ""}`}>
          <textarea rows={mode === "task" ? 2 : 1} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey}
            placeholder={mode === "msg" ? "Повідомлення…" : mode === "note" ? "Нотатка (бачать лише менеджери)…" : "Що зробити…"}
            title={mode === "task" ? undefined : "Enter - відправити, Shift+Enter - новий рядок"} />
          <button className="send" onClick={submit} disabled={!text.trim() || busy} aria-label={mode === "msg" ? "Відправити" : "Зберегти"}>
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
        У «Чатах» його діалоги сховані за замовчуванням. Зняти позначку можна тут же.
      </p>
      <div className="field"><label className="label">Причина (необовʼязково)</label>
        <input className="input" autoFocus placeholder="Наприклад: партнер, особистий контакт" value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
    </Modal>
  );
}

function PassportModal({ clientId, value, onClose, onDone }: { clientId: string; value: Passport | null; onClose: () => void; onDone: () => void }) {
  const [p, setP] = useState<Passport>(value ?? {});
  const [busy, setBusy] = useState(false);
  const f = (k: keyof Passport, label: string, type = "text") => (
    <div className="field"><label className="label">{label}</label><input className="input" type={type} value={p[k] ?? ""} onChange={(e) => setP({ ...p, [k]: e.target.value })} /></div>
  );
  async function save() {
    setBusy(true);
    try { await api(`/api/clients/${clientId}/passport`, { method: "PUT", body: { passport: p } }); toast("Паспорт збережено (зашифровано)"); onDone(); }
    catch (e) { toast((e as ApiError).message, true); setBusy(false); }
  }
  return (
    <Modal title="Паспортні дані" onClose={onClose}
      footer={<><button className="btn btn-ghost" onClick={onClose}>Скасувати</button><button className="btn btn-primary" disabled={busy} onClick={save}>Зберегти</button></>}>
      {f("fullNameLatin", "Прізвище та імʼя латиницею")}
      <div className="grid-2" style={{ gap: 10 }}>{f("number", "Номер")}{f("nationality", "Громадянство")}</div>
      <div className="grid-2" style={{ gap: 10 }}>{f("issuedAt", "Дата видачі", "date")}{f("validUntil", "Дійсний до", "date")}</div>
      {f("issuedBy", "Ким виданий")}
      <div className="small muted">Зберігається зашифровано, бачать лише користувачі з правом «Паспорти».</div>
    </Modal>
  );
}
