"use client";
/**
 * Повідомлення переписки: одна розмітка для картки клієнта і для «Людей з реклами» в маркетингу (запис 151).
 */
import { useEffect, useRef, useState } from "react";
import { api, ApiError } from "./api";
import { askConfirm, askText, Icon, toast } from "./components";
import { PLATFORM } from "./labels";
import { PreviewCard } from "./PreviewCard";
import { canDo, useMe } from "./Shell";
import type { Message } from "./types";

export type Conv = {
  conversation: { id: string; externalId: string; kind: "direct" | "group"; title: string | null; unreadCount: number; lastInboundAt: string | null; lastMessageAt: string | null };
  account: { id: string; name: string; platform: string; ownerUserId: string | null };
  username: string | null;
};
export type FeedMsg = Message & { conversationId: string };
/** Що можна зробити з повідомленням у картці; у перегляді з маркетингу цього немає */
export type MsgTools = { onReply?: (m: FeedMsg) => void; docs?: { clientId: string; dealId: string | null; onSaved: () => void } };

export const DAY = 24 * 3600 * 1000;
/** Вкладка «Коментарі»: усі коментарі людини під постами одного акаунта (запис 36) */
export const isComments = (c?: Conv) => !!c?.conversation.externalId?.startsWith("comments:");
export const timeOf = (at: number | string) => new Date(at).toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit" });

/** Месенджери, де відповідь приходить клієнту з цитатою. Instagram через посередника цитату не приймає */
const QUOTES = new Set(["telegram", "whatsapp", "messenger"]);
export const canQuote = (c?: Conv) => !!c && QUOTES.has(c.account.platform) && !isComments(c);

const KIND_NAME: Record<string, string> = { image: "Фото", video: "Відео", audio: "Голосове", sticker: "Стікер", file: "Файл" };
/** Коротко про повідомлення: текст або назва вкладення */
export function brief(m: { text: string | null; attachments?: { kind: string; fileName?: string | null }[]; kind?: string | null }): string {
  const t = m.text?.replace(/\s+/g, " ").trim();
  if (t) return t;
  const a = m.attachments?.[0];
  if (a?.fileName) return a.fileName;
  const k = a?.kind ?? m.kind;
  return k ? KIND_NAME[k] ?? "Файл" : "Повідомлення";
}

function CommentView({ m, onReplied, readOnly }: { m: FeedMsg; onReplied: () => void; readOnly?: boolean }) {
  const me = useMe();
  const meta = (m.meta ?? {}) as Record<string, string | boolean | null>;
  const canSend = !readOnly && canDo(me, "chats", "create");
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

export function MsgView({ m, author, conv, showChannel, onReplied, tools, readOnly }: { m: FeedMsg; author: string | null; conv?: Conv; showChannel: boolean; onReplied: () => void; tools?: MsgTools; readOnly?: boolean }) {
  if ((m.meta as Record<string, unknown> | null)?.type === "comment") return <CommentView m={m} onReplied={onReplied} readOnly={readOnly} />;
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
  const canReply = !readOnly && !!tools?.onReply && !m.deletedAt && canQuote(conv);
  return (
    <div className={cls} style={m.senderType === "automation" ? { alignSelf: "flex-end" } : undefined}>
      {m.replyTo && (
        <div className="msg-quote">
          <b>{m.replyTo.direction === "out" ? "Ми" : "Клієнт"}</b>
          <span className="msg-quote-text">{brief(m.replyTo)}</span>
        </div>
      )}
      {label && !igCard && <div className="msg-label">{label}</div>}
      {igCard && (
        <PreviewCard previewKey={igImage ? `att:${igImage.id}` : null} head={label!} shape={meta.story ? "story" : "square"}
          sub={meta.story === "reply" ? "відповідь клієнта нижче" : meta.share ? "переслав вам" : null}
          href={typeof meta.shareUrl === "string" ? meta.shareUrl : null}
          />
      )}
      {m.attachments.filter((a) => !igCard || a.id !== igImage?.id).map((a) => <AttachmentView key={a.id} a={a} story={!!meta.story} docs={readOnly ? undefined : tools?.docs} />)}
      {Array.isArray(meta.media) && (meta.media as string[]).map((k, i) => <div key={i} className="small" style={{ opacity: .8 }}><Icon name="clip" size={12} /> {ARCHIVE_MEDIA[k] ?? "Файл"} з архіву</div>)}
      {m.text}
      {typeof meta.shareUrl === "string" && !igCard && <div><a className="link-accent small" href={meta.shareUrl} target="_blank" rel="noreferrer">Відкрити в Instagram</a></div>}
      {(reactions.client || reactions.us) && (
        <div className="msg-reactions">{reactions.client && <span title="Реакція клієнта">{reactions.client}</span>}{reactions.us && <span title="Наша реакція">{reactions.us}</span>}</div>
      )}
      <div className="msg-meta">
        {[ch, replyMode ? (replyMode === "public" ? "відповідь під коментарем" : "в особисті з коментаря") : null, who, timeOf(m.sentAt)].filter(Boolean).join(" · ")}
        {m.editedAt ? " · змінено" : ""}{m.deletedAt ? (out ? " · видалено" : " · видалено клієнтом") : ""}
        {canReply && <span className="msg-actions"><button onClick={() => tools!.onReply!(m)}>відповісти</button></span>}
        {!readOnly && out && !m.deletedAt && conv?.account.platform === "telegram" && <MsgActions m={m} onDone={onReplied} />}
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
function AttachmentView({ a, story, docs }: { a: FeedMsg["attachments"][number]; story: boolean; docs?: MsgTools["docs"] }) {
  const [failed, setFailed] = useState(false);
  const src = `/api/media/${a.id}`;
  const name = a.fileName ?? KIND_NAME[a.kind] ?? "Файл";
  if (a.status === "failed" || failed) return <div className="small" style={{ opacity: .8 }}><Icon name="clip" size={12} /> {story ? "Історія вже недоступна" : name}</div>;
  if (a.kind === "video") return <video className="msg-media" src={src} controls preload="none" onError={() => setFailed(true)} />;
  if (a.kind === "audio") return <audio className="msg-audio" src={src} controls preload="none" onError={() => setFailed(true)} />;
  const body = a.kind === "image" || a.kind === "sticker"
    ? <a href={src} target="_blank" rel="noreferrer"><img className={`msg-media ${a.kind === "sticker" ? "sticker" : ""}`} src={src} alt={name} loading="lazy" onError={() => setFailed(true)} /></a>
    : <a className="small link-accent" href={src} target="_blank" rel="noreferrer"><Icon name="clip" size={12} /> {name}</a>;
  if (!docs || a.kind === "sticker" || story) return a.kind === "file" ? <div>{body}</div> : body;
  return <div className="att">{body}<ToDocs a={a} docs={docs} /></div>;
}

const DOC_CATEGORIES = ["Паспорт", "Договір", "Квитки", "Віза", "Страховка", "Інше"];

/** «У документи»: файл з переписки одразу лягає в документи клієнта (запис 151) */
function ToDocs({ a, docs }: { a: FeedMsg["attachments"][number]; docs: NonNullable<MsgTools["docs"]> }) {
  const me = useMe();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const off = (e: Event) => { if (e instanceof globalThis.KeyboardEvent ? e.key === "Escape" : !box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", off); document.addEventListener("keydown", off);
    return () => { document.removeEventListener("mousedown", off); document.removeEventListener("keydown", off); };
  }, [open]);
  if (a.docCategory) return <div className="att-doc saved"><Icon name="check" size={13} stroke={2.4} /> У документах: {a.docCategory}</div>;
  if (!canDo(me, "clients", "edit")) return null;
  const cats = me.permissions.sensitive.passport ? DOC_CATEGORIES : DOC_CATEGORIES.filter((c) => c !== "Паспорт");
  async function save(category: string) {
    setBusy(true);
    try {
      await api(`/api/clients/${docs.clientId}/documents/from-chat`, { body: { attachmentId: a.id, category, dealId: docs.dealId } });
      toast(`Збережено в документах: ${category}`); setOpen(false); docs.onSaved();
    } catch (e) { toast((e as ApiError).message, true); }
    finally { setBusy(false); }
  }
  return (
    <div className={`att-doc ${open ? "open" : ""}`} ref={box}>
      <button className="att-doc-btn" aria-expanded={open} disabled={busy} onClick={() => setOpen(!open)}><Icon name="folder" size={13} /> {busy ? "Зберігаю…" : "У документи"}</button>
      {open && !busy && <div className="att-doc-menu" role="menu">{cats.map((c) => <button key={c} role="menuitem" onClick={() => save(c)}>{c}</button>)}</div>}
    </div>
  );
}
