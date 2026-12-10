/**
 * Zernio: Instagram (2 акаунти), Facebook Messenger (2 сторінки), WhatsApp Business API.
 * Назви полів вебхука взяті з документації Zernio і позначені [перевірити] - звірити на першій реальній події.
 * Подія з власного телефону менеджера (нативний додаток) - message.sent без ознаки відправки через API.
 */
import type { NormalizedEvent, ParsedWebhook, Platform } from "./types";
import type { Referral } from "../domain/touchpoints";
import { attachmentKind, hmacHex, pick, safeEqual, sha, str, toDate } from "./util";

export function verifyZernio(rawBody: string, headers: Headers, secret = process.env.ZERNIO_WEBHOOK_SECRET): boolean {
  if (!secret) return false;
  // [перевірити] назва заголовка і формат підпису (hex / sha256=hex)
  const sig = (headers.get("x-zernio-signature") ?? headers.get("x-late-signature") ?? "").replace(/^sha256=/, "");
  return sig.length > 0 && safeEqual(sig, hmacHex(secret, rawBody));
}

function platformOf(v: unknown): Platform {
  const s = String(v ?? "").toLowerCase();
  if (s.includes("whatsapp")) return "whatsapp";
  if (s.includes("messenger") || s === "facebook") return "messenger";
  if (s.includes("telegram")) return "telegram";
  return "instagram";
}

export function zernioReferral(src: unknown): Referral | null {
  const r = pick(src, "referral", "metadata.referral", "message.referral", "data.referral");
  const ctwa = str(pick(src, "ctwa_clid", "ctwaClid", "metadata.ctwa_clid", "referral.ctwa_clid", "metadata.referral.ctwa_clid"));
  if (!r && !ctwa) return null;
  return {
    adId: str(pick(r, "ad_id", "adId", "source_id", "sourceId")),
    adTitle: str(pick(r, "ads_context_data.ad_title", "headline", "adTitle", "ad_title")),
    source: str(pick(r, "source", "source_type", "sourceType", "type")) ?? (ctwa ? "ADS" : null),
    ref: str(pick(r, "ref")),
    ctwaClid: ctwa,
    campaignId: str(pick(r, "campaign_id", "campaignId")),
    campaignName: str(pick(r, "campaign_name", "campaignName")),
    adsetId: str(pick(r, "adset_id", "adsetId")),
    adsetName: str(pick(r, "adset_name", "adsetName")),
    adName: str(pick(r, "ad_name", "adName")),
    raw: r ?? { ctwa_clid: ctwa },
  };
}

export function parseZernio(body: any): ParsedWebhook {
  const eventType = String(pick(body, "event", "type") ?? "unknown");
  const d = pick(body, "data") ?? body;
  const accountExternalId = String(pick(d, "accountId", "account_id", "account.id") ?? "unknown");
  const platform = platformOf(pick(d, "platform", "account.platform", "conversation.platform"));
  const base = { provider: "zernio" as const, platform, accountExternalId, accountName: str(pick(d, "account.name", "account.username")) };
  const conversationExternalId = String(pick(d, "conversationId", "conversation_id", "conversation.id", "message.conversationId") ?? "");
  const msg = pick(d, "message") ?? d;
  const messageId = str(pick(msg, "id", "messageId", "platformMessageId"));
  const externalEventId = String(pick(body, "id", "eventId", "event_id") ?? `${eventType}:${messageId ?? sha(JSON.stringify(body))}`);
  const contactSrc = pick(d, "sender", "contact", "participant", "conversation.participant", "from");
  const contact = contactSrc ? {
    externalUserId: String(pick(contactSrc, "id", "platformId", "psid", "igsid", "phone", "wa_id") ?? ""),
    username: str(pick(contactSrc, "username", "handle")),
    displayName: str(pick(contactSrc, "name", "displayName", "fullName")),
    phone: str(pick(contactSrc, "phone", "phoneNumber", "wa_id")),
  } : null;
  const at = toDate(pick(msg, "createdAt", "timestamp", "sentAt") ?? pick(body, "timestamp"));
  const events: NormalizedEvent[] = [];

  if (eventType === "message.received" || eventType === "message.sent") {
    if (!messageId || !conversationExternalId) return { externalEventId, eventType, events: [{ kind: "ignored", reason: "no message id" }] };
    const out = eventType === "message.sent" || pick(msg, "direction") === "outgoing";
    // [перевірити] sentVia: "api" - відправлено з CRM; null/"app"/"whatsapp_business_app" - з телефону
    const sentVia = str(pick(msg, "sentVia", "sent_via", "source"));
    const senderType = !out ? "client" : sentVia === "api" ? "user" : sentVia === "automation" ? "automation" : "native_app";
    const atts = (pick(msg, "attachments") ?? []) as any[];
    events.push({
      ...base, kind: "message", conversationExternalId, conversationKind: "direct",
      contact: contact && contact.externalUserId ? contact : null,
      message: {
        externalId: messageId, direction: out ? "out" : "in", senderType, text: str(pick(msg, "text", "content", "body")), sentAt: at,
        attachments: atts.map((a) => ({ kind: attachmentKind(pick(a, "type", "mimeType")), url: str(pick(a, "url", "payload.url")), mime: str(pick(a, "mimeType", "mime")), fileName: str(pick(a, "name", "fileName")) })),
        replyToExternalId: str(pick(msg, "replyTo", "reply_to.mid", "replyToId")),
      },
      referral: zernioReferral(msg) ?? zernioReferral(d),
    });
  } else if (eventType === "message.edited") {
    if (messageId) events.push({ ...base, kind: "message_edited", conversationExternalId, externalId: messageId, text: str(pick(msg, "text")), at });
  } else if (eventType === "message.deleted") {
    if (messageId) events.push({ ...base, kind: "message_deleted", conversationExternalId, externalId: messageId, at });
  } else if (eventType === "referral.received" || eventType === "conversation.started") {
    const referral = zernioReferral(d);
    if (referral && contact?.externalUserId) events.push({ ...base, kind: "referral", conversationExternalId: conversationExternalId || null, contact, referral, at });
    else events.push({ kind: "ignored", reason: "no referral" });
  } else {
    events.push({ kind: "ignored", reason: `event ${eventType}` });
  }
  return { externalEventId, eventType, events };
}
