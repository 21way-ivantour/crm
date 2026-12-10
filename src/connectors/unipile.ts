/**
 * Unipile: особисті Telegram-акаунти менеджерів (бізнес-акаунти Premium), включно з групами.
 * is_sender=true - написав наш менеджер (з CRM або з телефону). Повідомлення, відправлені з CRM,
 * розпізнаються за ID у черзі вихідних. Вкладення Unipile віддає через API - зберігаємо посилання unipile://.
 */
import type { NormalizedEvent, ParsedWebhook } from "./types";
import { attachmentKind, checkSharedSecret, pick, str, toDate } from "./util";

export const verifyUnipile = (headers: Headers, url: URL, secret: string | undefined = process.env.UNIPILE_WEBHOOK_SECRET) => checkSharedSecret(secret, headers, url);

export function parseUnipile(body: any): ParsedWebhook {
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
  // Для особистого діалогу співрозмовник - відправник вхідного або перший учасник, що не ми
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
        attachments: atts.map((a) => ({
          kind: attachmentKind(pick(a, "type", "mimetype")), url: `unipile://${messageId}/${pick(a, "id") ?? ""}`,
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
