/**
 * Unipile: особисті Telegram-акаунти менеджерів (бізнес-акаунти Premium), включно з групами.
 * Основна версія - API v2 (запис 40): подія {id, type, account_id, account_provider, payload}.
 * is_sender=true - написав наш менеджер (з CRM або з телефону). Повідомлення, відправлені з CRM,
 * розпізнаються за ID у черзі вихідних. Вкладення не завантажуємо: зберігаємо адресу unipile2://…,
 * файл показується на льоту через /api/media (запис 37).
 * Старий формат v1 (поле event) теж приймається - на випадок, якщо вебхук ще старий.
 */
import type { AttachmentIn, MessageEvent, NormalizedEvent, ParsedWebhook } from "./types";
import { attachmentKind, checkSharedSecret, pick, str, toDate } from "./util";
import { verifyUnipileSignature } from "./unipileApi";

/** v2 - підпис unipile-signature; v1 - простий секрет у адресі (?secret=) */
export function verifyUnipile(raw: string, headers: Headers, url: URL, secret: string | undefined = process.env.UNIPILE_WEBHOOK_SECRET) {
  const sig = headers.get("unipile-signature");
  if (sig) return verifyUnipileSignature(raw, sig, secret);
  return checkSharedSecret(secret, headers, url);
}

export const unipileAttachmentRef = (accountId: string, chatId: string, messageId: string, attId: string) =>
  `unipile2://${encodeURIComponent(accountId)}/${encodeURIComponent(chatId)}/${encodeURIComponent(messageId)}/${encodeURIComponent(attId)}`;

/** Аватарка Telegram доступна лише з ключем API - показуємо через CRM */
export const telegramAvatarPath = (accountId: string, userId: string) => `/api/media/tg-avatar/${encodeURIComponent(accountId)}/${encodeURIComponent(userId)}`;

function attachmentsV2(accountId: string, chatId: string, messageId: string, atts: any[]): AttachmentIn[] {
  return (atts ?? []).filter((a) => a && !pick(a, "is_unavailable")).map((a, i) => {
    const t = String(pick(a, "type") ?? "");
    const kind = pick(a, "sticker") ? "sticker" as const : t === "img" ? "image" as const : t === "shared_content" ? "other" as const : attachmentKind(t || pick(a, "mimetype"));
    return {
      kind, url: unipileAttachmentRef(accountId, chatId, messageId, String(pick(a, "id") ?? i)),
      mime: str(pick(a, "mimetype")), fileName: str(pick(a, "filename", "file_name")), sizeBytes: Number(pick(a, "file_size")) || null,
    };
  });
}

/**
 * Повідомлення v2 (Message: id, chat_id, sender_id, sender{display_name, public_identifier}, is_sender, text, timestamp,
 * attachments, quoted{id}, is_event, event_type) → внутрішній формат. Тип чату й співрозмовника уточнює ingest (chatLookup).
 */
export function unipileMessageToEvent(accountId: string, accountName: string | null, m: any, opts: { history?: boolean } = {}): MessageEvent | null {
  const messageId = str(pick(m, "id", "message_id", "provider_id"));
  const chatId = str(pick(m, "chat_id"));
  if (!messageId || !chatId) return null;
  if (pick(m, "is_event") === true && Number(pick(m, "event_type")) !== 17) return null; // службові події групи
  const isSender = pick(m, "is_sender") === true;
  const sender = pick(m, "sender") ?? {};
  const senderId = str(pick(m, "sender_id")) ?? str(pick(sender, "id"));
  const senderName = str(pick(sender, "display_name", "name"));
  return {
    provider: "unipile", platform: "telegram", accountExternalId: accountId, accountName,
    kind: "message", conversationExternalId: chatId, conversationKind: "direct", chatLookup: true, history: opts.history,
    contact: !isSender && senderId ? {
      externalUserId: senderId, username: str(pick(sender, "public_identifier", "username")), displayName: senderName,
      avatarUrl: telegramAvatarPath(accountId, senderId),
    } : null,
    message: {
      externalId: messageId, direction: isSender ? "out" : "in", senderType: isSender ? "native_app" : "client",
      text: str(pick(m, "text")), sentAt: toDate(pick(m, "timestamp", "date")),
      attachments: attachmentsV2(accountId, chatId, messageId, (pick(m, "attachments") ?? []) as any[]),
      replyToExternalId: str(pick(m, "quoted.id", "quoted.provider_id")),
      senderExternalId: senderId, senderName,
      meta: (pick(m, "attachments") as any[] | undefined)?.some((a) => pick(a, "type") === "shared_content") ? { share: "post" } : null,
    },
  };
}

export function parseUnipile(body: any): ParsedWebhook {
  if (pick(body, "type") && pick(body, "payload") !== undefined) return parseV2(body);
  return parseV1(body);
}

function parseV2(body: any): ParsedWebhook {
  const type = String(pick(body, "type"));
  const accountId = String(pick(body, "account_id") ?? "unknown");
  const p = pick(body, "payload") ?? {};
  const externalEventId = String(pick(body, "id") ?? `${type}:${accountId}:${pick(p, "id") ?? pick(p, "message_id") ?? Date.now()}`);
  const provider = String(pick(body, "account_provider") ?? "telegram").toLowerCase();
  if (!provider.includes("telegram")) return { externalEventId, eventType: type, events: [{ kind: "ignored", reason: `provider ${provider}` }] };
  const base = { provider: "unipile" as const, platform: "telegram" as const, accountExternalId: accountId, accountName: str(pick(body, "account_name")) };
  const events: NormalizedEvent[] = [];
  if (type === "message.new") {
    const ev = unipileMessageToEvent(accountId, base.accountName, p);
    events.push(ev ?? { kind: "ignored", reason: "service message" });
  } else if (type === "message.update") {
    const id = str(pick(p, "id")); const chat = str(pick(p, "chat_id"));
    if (id && chat) {
      if (pick(p, "is_deleted") === true) events.push({ ...base, kind: "message_deleted", conversationExternalId: chat, externalId: id, at: new Date() });
      else events.push({ ...base, kind: "message_edited", conversationExternalId: chat, externalId: id, text: str(pick(p, "text")), at: new Date() });
    }
  } else if (type === "message.delete") {
    const id = str(pick(p, "id", "message_id")); const chat = str(pick(p, "chat_id"));
    if (id && chat) events.push({ ...base, kind: "message_deleted", conversationExternalId: chat, externalId: id, at: new Date() });
  } else if (type === "message.reaction.new") {
    // {chat_id, message_id, reaction} - хто поставив, у документації не розписано [перевірити на живій події]
    const chat = str(pick(p, "chat_id"));
    const r = pick(p, "reaction") ?? {};
    const by = str(pick(r, "sender_id", "user_id", "sender.id"));
    const isSender = pick(r, "is_sender") === true;
    if (chat) events.push({
      ...base, kind: "reaction", conversationExternalId: chat, chatLookup: true,
      targetExternalId: str(pick(p, "message_id")), emoji: typeof r === "string" ? r : str(pick(r, "value", "emoji", "reaction")),
      removed: pick(r, "removed") === true || pick(r, "action") === "removed", fromClient: !isSender,
      contact: !isSender && by ? { externalUserId: by } : null,
      externalId: `reaction:${externalEventId}`, at: toDate(pick(r, "timestamp") ?? pick(body, "created_at")),
    });
  }
  if (!events.length) events.push({ kind: "ignored", reason: `event ${type}` });
  return { externalEventId, eventType: type, events };
}

/** Старий формат v1 (поле event, attendees) */
function parseV1(body: any): ParsedWebhook {
  const eventType = String(pick(body, "event") ?? "unknown");
  const messageId = str(pick(body, "message_id", "provider_message_id"));
  const chatId = str(pick(body, "chat_id"));
  const accountExternalId = String(pick(body, "account_id") ?? "unknown");
  const externalEventId = `${eventType}:${accountExternalId}:${messageId ?? chatId ?? Date.now()}`;
  const accountType = String(pick(body, "account_type") ?? "TELEGRAM").toLowerCase();
  if (!accountType.includes("telegram")) return { externalEventId, eventType, events: [{ kind: "ignored", reason: `account_type ${accountType}` }] };
  const base = { provider: "unipile" as const, platform: "telegram" as const, accountExternalId, accountName: str(pick(body, "account_info.name", "account_info.username")) };
  const isGroup = Boolean(pick(body, "is_group")) || (Array.isArray(pick(body, "attendees")) && pick(body, "attendees").length > 2);
  const isSender = Boolean(pick(body, "is_sender"));
  const sender = pick(body, "sender") ?? {};
  const attendees = (pick(body, "attendees") ?? []) as any[];
  const counterpart = isSender ? attendees.find((a) => !a?.is_self) ?? null : sender;
  const contact = counterpart ? {
    externalUserId: String(pick(counterpart, "attendee_provider_id", "provider_id", "attendee_id", "id") ?? ""),
    username: str(pick(counterpart, "attendee_public_identifier", "username", "public_identifier")),
    displayName: str(pick(counterpart, "attendee_name", "name", "display_name")),
    phone: str(pick(counterpart, "attendee_specifics.phone_number", "phone")),
  } : null;
  const at = toDate(pick(body, "timestamp"));
  const events: NormalizedEvent[] = [];
  if (eventType === "message_received" || eventType === "message_sent") {
    if (!messageId || !chatId) return { externalEventId, eventType, events: [{ kind: "ignored", reason: "no ids" }] };
    const atts = (pick(body, "attachments") ?? []) as any[];
    events.push({
      ...base, kind: "message", conversationExternalId: chatId, conversationKind: isGroup ? "group" : "direct",
      groupTitle: isGroup ? str(pick(body, "subject", "chat_name")) : null,
      contact: contact?.externalUserId ? contact : null,
      message: {
        externalId: messageId, direction: isSender ? "out" : "in", senderType: isSender ? "native_app" : "client",
        text: str(pick(body, "message", "text")), sentAt: at,
        attachments: atts.map((a, i) => ({
          kind: attachmentKind(pick(a, "type", "mimetype")), url: unipileAttachmentRef(accountExternalId, chatId, messageId, String(pick(a, "id") ?? i)),
          mime: str(pick(a, "mimetype")), fileName: str(pick(a, "file_name", "name")), sizeBytes: Number(pick(a, "file_size", "size")) || null,
        })),
        replyToExternalId: str(pick(body, "quoted.provider_id", "quoted.id")),
        senderExternalId: str(pick(sender, "attendee_provider_id", "attendee_id")),
        senderName: str(pick(sender, "attendee_name")),
      },
    });
  } else if (eventType === "message_edited" && messageId && chatId) {
    events.push({ ...base, kind: "message_edited", conversationExternalId: chatId, externalId: messageId, text: str(pick(body, "message")), at });
  } else if (eventType === "message_deleted" && messageId && chatId) {
    events.push({ ...base, kind: "message_deleted", conversationExternalId: chatId, externalId: messageId, at });
  } else {
    events.push({ kind: "ignored", reason: `event ${eventType}` });
  }
  return { externalEventId, eventType, events };
}
