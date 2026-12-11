"use client";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { api, ApiError } from "./api";
import { Avatar, Empty, Icon, Modal, PlatformPill, toast } from "./components";
import { ClientDealPanel } from "./ClientDealPanel";
import { dayLabel, timeShort } from "./format";
import { PLATFORM } from "./labels";
import { canDo, useMe, useTabs } from "./Shell";
import type { InboxItem, Message, UserLite } from "./types";
import { useData, useRef0 } from "./useData";

type Filter = "all" | "unread" | "mine" | "excluded";

/** Єдина стрічка всіх месенджерів: список діалогів | листування | клієнт і угода */
export function ChatsScreen() {
  const params = useSearchParams();
  const router = useRouter();
  const selected = params.get("c");
  const [filter, setFilter] = useState<Filter>("all");
  const [platform, setPlatform] = useState<string>("");
  const [q, setQ] = useState("");
  const qs = new URLSearchParams();
  if (filter === "unread") qs.set("unread", "1");
  if (filter === "mine") qs.set("mine", "1");
  if (filter === "excluded") qs.set("excluded", "only");
  if (platform) qs.set("platform", platform);
  qs.set("limit", "100");
  const { data: inbox, reload } = useData<InboxItem[]>(`/api/inbox?${qs}`, 5000);
  const list = useMemo(() => {
    const term = q.trim().toLowerCase();
    return (inbox ?? []).filter((i) => !term || (i.client?.displayName ?? i.conversation.title ?? "").toLowerCase().includes(term));
  }, [inbox, q]);
  const current = inbox?.find((i) => i.conversation.id === selected) ?? null;
  const select = (id: string | null) => router.replace(id ? `/chats?c=${id}` : "/chats", { scroll: false });

  return (
    <div className={`chats ${selected ? "open" : ""}`}>
      <section className="conv-list">
        <div className="conv-list-head">
          <h1>Чати</h1>
          <div className="search" style={{ minWidth: 0, height: 40, boxShadow: "none" }}>
            <Icon name="search" size={16} />
            <input placeholder="Пошук за імʼям" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <div className="chips">
            {(["all", "unread", "mine", "excluded"] as Filter[]).map((f) => (
              <button key={f} className={`chip ${filter === f ? "active" : ""}`} onClick={() => setFilter(f)}>
                {f === "all" ? "Усі" : f === "unread" ? "Непрочитані" : f === "mine" ? "Мої" : "Поза воронкою"}
              </button>
            ))}
            <select className="chip" value={platform} onChange={(e) => setPlatform(e.target.value)} aria-label="Канал">
              <option value="">Усі канали</option>
              {["instagram", "messenger", "whatsapp", "telegram", "site"].map((p) => <option key={p} value={p}>{PLATFORM[p]!.name}</option>)}
            </select>
          </div>
        </div>
        <div className="conv-scroll">
          {inbox === null && <Empty>Завантаження…</Empty>}
          {inbox !== null && list.length === 0 && <Empty>Діалогів немає</Empty>}
          {list.map((i) => {
            const name = i.client?.displayName ?? i.conversation.title ?? "Без імені";
            const waiting = i.conversation.lastInboundAt && (!i.conversation.lastOutboundAt || i.conversation.lastOutboundAt < i.conversation.lastInboundAt);
            return (
              <div key={i.conversation.id} className={`conv ${selected === i.conversation.id ? "active" : ""}`} onClick={() => select(i.conversation.id)}>
                <Avatar name={name} platform={i.account.platform} />
                <div className="conv-body">
                  <div className="conv-top">
                    <span className="conv-name ellipsis">{name}</span>
                    <span className="small muted">{timeShort(i.conversation.lastMessageAt)}</span>
                  </div>
                  <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                    <span className="small muted ellipsis" style={{ flex: 1 }}>{i.lastText ?? "Вкладення"}</span>
                    {i.conversation.unreadCount > 0 ? <span className="unread">{i.conversation.unreadCount}</span>
                      : waiting ? <span className="dot" style={{ background: "var(--accent2)" }} title="Чекає відповіді" /> : null}
                  </div>
                  <div className="small muted ellipsis">{i.account.name}{i.conversation.kind === "group" ? " · група" : ""}</div>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {current ? <Thread key={current.conversation.id} item={current} onBack={() => select(null)} onSent={reload} />
        : <section className="thread"><Empty>Оберіть діалог зліва</Empty></section>}

      <aside className="side">
        {current?.conversation.clientId ? <ClientDealPanel clientId={current.conversation.clientId} onChanged={reload} />
          : current ? <div className="muted">Груповий чат - без картки клієнта.</div> : null}
      </aside>
    </div>
  );
}

function Thread({ item, onBack, onSent }: { item: InboxItem; onBack: () => void; onSent: () => void }) {
  const me = useMe();
  const tabs = useTabs();
  const id = item.conversation.id;
  const { data, reload, setData } = useData<{ messages: Message[] }>(`/api/conversations/${id}/messages?limit=100`, 3000);
  const users = useRef0<UserLite[]>("/api/users");
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [linking, setLinking] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  const count = data?.messages.length ?? 0;
  const name = item.client?.displayName ?? item.conversation.title ?? "Без імені";
  const canSend = canDo(me, "chats", "create") && item.account.platform !== "site";

  useEffect(() => { bottom.current?.scrollIntoView({ block: "end" }); }, [count]);
  useEffect(() => {
    if (item.conversation.unreadCount > 0) api(`/api/conversations/${id}/read`, { body: {} }).then(onSent).catch(() => {});
  }, [id, item.conversation.unreadCount, onSent]);

  async function send() {
    const t = text.trim();
    if (!t || sending) return;
    setSending(true);
    const key = crypto.randomUUID();
    try {
      const ob = await api<{ status: string; error: string | null }>(`/api/conversations/${id}/messages`, { body: { text: t, idempotencyKey: key } });
      if (ob.status === "failed") toast("Не вдалося відправити. Повідомлення в розділі «Проблеми»", true);
      setText("");
      await reload(); onSent();
    } catch (e) {
      toast((e as ApiError).message, true);
    } finally { setSending(false); }
  }

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
  }

  const userName = (uid: string | null) => users?.find((u) => u.id === uid)?.fullName ?? "Менеджер";
  let lastDay = "";

  return (
    <section className="thread">
      <div className="thread-head">
        <button className="icon-btn back" onClick={onBack} aria-label="Назад"><Icon name="back" size={18} /></button>
        <Avatar name={name} platform={item.account.platform} size="sm" />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontWeight: 600 }} className="ellipsis">{name}</div>
          <div className="small muted">{item.account.name}</div>
        </div>
        <PlatformPill platform={item.account.platform} />
        {item.client && <button className="btn btn-sm" onClick={() => tabs.open(item.client!.id, item.client!.displayName)} title="Відкрити робоче місце клієнта у вкладці"><Icon name="external" size={16} />Відкрити клієнта</button>}
        {item.conversation.kind === "direct" && canDo(me, "clients", "edit") && (
          <button className="btn btn-sm" onClick={() => setLinking(true)} title="Обʼєднати з наявним клієнтом"><Icon name="link" size={16} />Привʼязати</button>
        )}
      </div>
      <div className="messages">
        {data === null && <Empty>Завантаження…</Empty>}
        {data?.messages.map((m) => {
          const day = dayLabel(m.sentAt);
          const sep = day !== lastDay ? <div className="day-sep" key={`d-${m.id}`}>{day}</div> : null;
          lastDay = day;
          const out = m.direction === "out";
          const cls = `msg ${out ? "out" : ""} ${m.senderType === "native_app" ? "native" : ""} ${m.senderType === "automation" ? "auto" : ""} ${m.deletedAt ? "deleted" : ""}`;
          const who = !out ? (item.conversation.kind === "group" ? m.senderName : null)
            : m.senderType === "user" ? userName(m.senderUserId) : m.senderType === "native_app" ? (item.account.ownerUserId ? `${userName(item.account.ownerUserId)} (з телефону)` : "з телефону") : m.senderType === "automation" ? "бот" : null;
          return (
            <FragmentKey key={m.id}>
              {sep}
              <div className={cls} style={m.senderType === "automation" ? { alignSelf: "flex-end" } : undefined}>
                {m.text}
                {m.attachments.map((a) => <div key={a.id} className="small" style={{ opacity: .8 }}>📎 {a.fileName ?? (a.kind === "image" ? "Фото" : a.kind === "audio" ? "Голосове" : a.kind === "video" ? "Відео" : "Файл")}</div>)}
                <div className="msg-meta">
                  {who ? `${who} · ` : ""}{new Date(m.sentAt).toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit" })}
                  {m.editedAt ? " · змінено" : ""}{m.deletedAt ? " · видалено клієнтом" : ""}
                </div>
              </div>
            </FragmentKey>
          );
        })}
        <div ref={bottom} />
      </div>
      {canSend ? (
        <div className="composer">
          <textarea rows={1} placeholder="Повідомлення…" title="Enter - відправити, Shift+Enter - новий рядок" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} />
          <button className="send" onClick={send} disabled={!text.trim() || sending} aria-label="Відправити"><Icon name="send" size={18} /></button>
        </div>
      ) : item.account.platform === "site" ? <div className="composer small muted">Заявка з сайту: відповідайте клієнту в месенджері або дзвінком.</div> : null}
      {linking && <LinkClientModal conversationId={id} onClose={() => setLinking(false)} onDone={() => { setLinking(false); onSent(); setData(null); reload(); }} />}
    </section>
  );
}

function FragmentKey({ children }: { children: React.ReactNode }) { return <>{children}</>; }

function LinkClientModal({ conversationId, onClose, onDone }: { conversationId: string; onClose: () => void; onDone: () => void }) {
  const [q, setQ] = useState("");
  const { data } = useData<{ id: string; displayName: string; primaryPhone: string | null }[]>(q.trim().length >= 2 ? `/api/clients?q=${encodeURIComponent(q.trim())}&limit=10` : null);
  async function link(clientId: string) {
    try {
      await api(`/api/conversations/${conversationId}/link`, { body: { clientId } });
      toast("Діалог привʼязано. Обʼєднання можна скасувати в картці клієнта");
      onDone();
    } catch (e) { toast((e as ApiError).message, true); }
  }
  return (
    <Modal title="Привʼязати до наявного клієнта" onClose={onClose}>
      <p className="muted" style={{ marginTop: 0 }}>Наприклад, менеджер перейшов у Telegram після кваліфікації. Картки обʼєднаються, угоди й історія зберуться в одну.</p>
      <input className="input" placeholder="Імʼя, телефон або @username" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
      <div style={{ marginTop: 12 }}>
        {data?.map((c) => (
          <div key={c.id} className="conv" onClick={() => link(c.id)}>
            <Avatar name={c.displayName} size="sm" />
            <div className="conv-body"><div style={{ fontWeight: 600 }}>{c.displayName}</div><div className="small muted">{c.primaryPhone ?? ""}</div></div>
          </div>
        ))}
        {data && data.length === 0 && <div className="muted small">Нікого не знайдено</div>}
      </div>
    </Modal>
  );
}
