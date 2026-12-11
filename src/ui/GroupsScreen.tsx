"use client";
import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { Empty, toast } from "./components";
import { dateTime } from "./format";
import type { Message } from "./types";
import { useData } from "./useData";

type Group = { id: string; title: string | null; lastMessageAt: string | null; unreadCount: number; accountName: string; platform: string };
type Page = { conversation: { id: string; title: string | null }; messages: Message[] };

const MEDIA: Record<string, string> = { image: "Фото", video: "Відео", audio: "Голосове", sticker: "Стікер" };

/** Групи (запис 61): групи заїздів у Telegram - уся переписка, можна писати з CRM */
export function GroupsScreen() {
  const [q, setQ] = useState("");
  const { data, reload } = useData<Group[]>(`/api/conversations?q=${encodeURIComponent(q.trim())}`);
  const [sel, setSel] = useState<string | null>(null);
  useEffect(() => { const t = setInterval(reload, 30_000); return () => clearInterval(t); }, [reload]);
  return (
    <div className="page groups-page">
      <div className="page-head"><h1>Групи</h1></div>
      <div className="groups-layout">
        <div className="groups-list card">
          <input className="input" placeholder="Пошук групи" value={q} onChange={(e) => setQ(e.target.value)} />
          {!data ? <div className="muted small">Завантаження…</div> : data.length === 0 ? <Empty>Груп ще немає - вони зʼявляться після завантаження Telegram</Empty> : data.map((g) => (
            <button key={g.id} className={`group-item ${sel === g.id ? "active" : ""}`} onClick={() => setSel(g.id)}>
              <div className="ellipsis" style={{ fontWeight: 600 }}>{g.title ?? "Група без назви"}</div>
              <div className="small muted ellipsis">{g.accountName}{g.lastMessageAt ? ` · ${dateTime(g.lastMessageAt)}` : ""}</div>
              {g.unreadCount > 0 && <span className="badge">{g.unreadCount}</span>}
            </button>
          ))}
        </div>
        <div className="groups-chat card">{sel ? <GroupChat key={sel} id={sel} onRead={reload} /> : <div className="empty-center">Виберіть групу зліва, щоб відкрити переписку</div>}</div>
      </div>
    </div>
  );
}

function GroupChat({ id, onRead }: { id: string; onRead: () => void }) {
  const [msgs, setMsgs] = useState<Message[]>([]);
  const [title, setTitle] = useState<string | null>(null);
  const [more, setMore] = useState(true);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  async function load(before?: string) {
    const p = await api<Page>(`/api/conversations/${id}/messages?limit=100${before ? `&before=${encodeURIComponent(before)}` : ""}`);
    setTitle(p.conversation.title);
    setMore(p.messages.length === 100);
    setMsgs((old) => before ? [...p.messages, ...old] : p.messages);
    if (!before) setTimeout(() => box.current?.scrollTo(0, box.current.scrollHeight), 0);
  }
  useEffect(() => {
    load().catch((e) => toast((e as Error).message, true));
    api(`/api/conversations/${id}/read`, { body: {} }).then(onRead).catch(() => {});
    const t = setInterval(() => load().catch(() => {}), 15_000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  async function send() {
    if (!text.trim()) return;
    setBusy(true);
    try {
      await api(`/api/conversations/${id}/messages`, { body: { text: text.trim(), idempotencyKey: crypto.randomUUID() } });
      setText(""); await load();
    } catch (e) { toast((e as Error).message, true); } finally { setBusy(false); }
  }

  return (
    <div className="group-chat">
      <div className="group-chat-head">{title ?? "Група"}</div>
      <div className="messages" ref={box}>
        {more && msgs.length > 0 && <button className="btn" style={{ alignSelf: "center" }} onClick={() => load(msgs[0]!.sentAt)}>Показати раніші</button>}
        {msgs.map((m) => (
          <div key={m.id} className={`msg ${m.direction === "out" ? "out" : ""} ${m.senderType === "native_app" ? "native" : ""}`}>
            {m.direction === "in" && m.senderName && <div className="msg-label">{m.senderName}</div>}
            {m.attachments.map((a) => <div key={a.id} className="small" style={{ opacity: .8 }}>📎 {a.fileName ?? MEDIA[a.kind] ?? "Файл"}</div>)}
            {m.text}
            <div className="msg-meta">{m.direction === "out" && m.senderType === "native_app" ? "з телефону · " : ""}{dateTime(m.sentAt)}{m.deletedAt ? " · видалено" : ""}</div>
          </div>
        ))}
      </div>
      <div className="group-composer">
        <textarea className="input" rows={2} placeholder="Повідомлення в групу" value={text} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }} />
        <button className="btn btn-primary" disabled={busy || !text.trim()} onClick={send}>Відправити</button>
      </div>
    </div>
  );
}
