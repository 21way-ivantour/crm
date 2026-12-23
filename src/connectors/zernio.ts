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

/** Посилання з кнопок і шаблонів повідомлення (ManyChat кладе посилання на гайд у кнопку, а не в текст) - запис 127 */
function linksMeta(msg: unknown): { links?: string[] } {
  const t = JSON.stringify(msg ?? null);
  const links = [...new Set([...t.matchAll(/https?:\\?\/\\?\/[^\s"'<>\\]+?\/g\/[a-z0-9][a-z0-9-]*/gi)].map((m) => m[0].replace(/\\\//g, "/")))].slice(0, 10);
  return links.length ? { links } : {};
}

/** Значення ключа з префіксом у metadata розмови: meta_ad_id, meta_ad_title, ctwa_source_id ... */
function metaKey(meta: unknown, ...keys: string[]): string | null {
  if (!meta || typeof meta !== "object") return null;
  for (const k of keys) {
    const v = (meta as Record<string, unknown>)[k];
    if (v !== undefined && v !== null && v !== "") return String(v);
  }
  return null;
}

/**
 * Рекламне джерело з будь-якого місця, де його віддає Zernio (запис 39, docs.zernio.com):
 * - message.received: metadata.referral {ref, source, type, ad_id, ads_context_data{ad_title, photo_url, video_url, post_id}}
 *   і metadata.ad - обʼєкт атрибуції {adId, name, campaignId, campaignName, adSetId, adSetName, platformPostId};
 * - картка розмови і conversation.started: adAttribution (той самий обʼєкт) і metadata з ключами meta_ad_* (Instagram/Facebook)
 *   або ctwa_* (WhatsApp).
 * UTM-міток у переписці з реклами немає - Meta передає лише оголошення.
 */
export function zernioReferral(src: unknown): Referral | null {
  const r = pick(src, "referral", "metadata.referral", "message.referral", "message.metadata.referral", "data.referral");
  const att = pick(src, "metadata.ad", "message.metadata.ad", "adAttribution", "conversation.adAttribution", "data.adAttribution", "ad");
  const cm = pick(src, "conversation.metadata", "metadata");
  const ctwa = str(pick(src, "ctwa_clid", "ctwaClid", "metadata.ctwa_clid", "referral.ctwa_clid", "metadata.referral.ctwa_clid", "conversation.metadata.ctwa_clid"));
  const metaAdId = metaKey(cm, "meta_ad_id", "meta_ad_ad_id", "ctwa_source_id");
  const metaTitle = metaKey(cm, "meta_ad_title", "meta_ad_headline", "meta_ad_name", "ctwa_headline");
  const metaSource = metaKey(cm, "meta_ad_source", "meta_ad_source_type", "ctwa_source_type");
  const attObj = att && typeof att === "object" && (pick(att, "adId", "name", "campaignId", "campaignName", "platformPostId") !== undefined) ? att : null;
  if (!r && !ctwa && !attObj && !metaAdId && !metaTitle && !metaSource) return null;
  const ctx = pick(r, "ads_context_data") ?? {};
  const adId = str(pick(r, "ad_id", "adId", "source_id", "sourceId")) ?? str(pick(attObj, "adId")) ?? metaAdId;
  const adTitle = str(pick(ctx, "ad_title")) ?? str(pick(r, "headline", "adTitle", "ad_title")) ?? str(pick(attObj, "name")) ?? metaTitle;
  const hasAd = Boolean(adId || attObj || ctwa || (metaSource && /ad/i.test(metaSource)) || metaAdId);
  return {
    adId,
    adTitle,
    source: str(pick(r, "source", "source_type", "sourceType")) ?? metaSource ?? (hasAd ? "ADS" : str(pick(r, "type"))),
    ref: str(pick(r, "ref")) ?? metaKey(cm, "meta_ad_ref", "ref"),
    ctwaClid: ctwa,
    campaignId: str(pick(r, "campaign_id", "campaignId")) ?? str(pick(attObj, "campaignId")),
    campaignName: str(pick(r, "campaign_name", "campaignName")) ?? str(pick(attObj, "campaignName")),
    adsetId: str(pick(r, "adset_id", "adsetId")) ?? str(pick(attObj, "adSetId", "adsetId")),
    adsetName: str(pick(r, "adset_name", "adsetName")) ?? str(pick(attObj, "adSetName", "adsetName")),
    adName: str(pick(r, "ad_name", "adName")) ?? str(pick(attObj, "name")),
    raw: {
      ...(r ? { referral: r } : {}), ...(attObj ? { attribution: attObj } : {}), ...(ctwa ? { ctwa_clid: ctwa } : {}),
      // Превʼю оголошення - лише посилання, файл не зберігаємо (запис 37)
      preview: {
        photoUrl: str(pick(ctx, "photo_url")) ?? metaKey(cm, "meta_ad_photo_url", "meta_ad_image_url", "ctwa_image_url"),
        videoUrl: str(pick(ctx, "video_url")) ?? metaKey(cm, "meta_ad_video_url"),
        postId: str(pick(ctx, "post_id")) ?? str(pick(attObj, "platformPostId")) ?? metaKey(cm, "meta_ad_post_id"),
        sourceUrl: metaKey(cm, "ctwa_source_url", "meta_ad_source_url"),
        body: metaKey(cm, "ctwa_body", "meta_ad_body"),
      },
    },
  };
}

/** Історії, пости й рілс у повідомленні (originalType вкладення або storyReply/isStoryMention з історії) */
export function zernioShareMeta(msg: unknown): Record<string, unknown> | null {
  const atts = (pick(msg, "attachments") ?? []) as any[];
  const types = atts.map((a) => String(pick(a, "originalType") ?? "").toLowerCase());
  const storyReply = pick(msg, "storyReply", "reply_to.story", "replyTo.story");
  if (types.includes("story_mention") || pick(msg, "isStoryMention") === true) return { story: "mention" };
  if (storyReply || types.includes("ig_story") || types.includes("story")) return { story: "reply", ...(typeof storyReply === "object" && storyReply ? { storyId: str(pick(storyReply, "id")) } : {}) };
  if (types.includes("ig_reel") || types.includes("reel")) return { share: "reel", ...shareRefs(atts) };
  if (types.includes("ig_post") || types.includes("post") || types.includes("share")) return { share: "post", ...shareRefs(atts) };
  return null;
}

/**
 * Номери пересланого поста (запис 44): ID медіа Instagram (у полях вкладення або в asset_id посилання) і короткий код
 * з адреси instagram.com/p/… - щоб звірити з каталогом оголошень рекламного кабінету.
 */
export function shareRefs(atts: unknown[]): { shareIds?: string[]; shortcodes?: string[] } {
  const ids = new Set<string>();
  const codes = new Set<string>();
  const visit = (v: unknown, key: string, depth: number) => {
    if (depth > 4 || v == null) return;
    if (typeof v === "string" || typeof v === "number") {
      const sv = String(v);
      if (/(media|post|asset|story|object)_?id$/i.test(key) && /^[\w-]{5,}$/.test(sv)) ids.add(sv);
      if (/^https?:\/\//.test(sv)) {
        try {
          const u = new URL(sv);
          for (const k of ["asset_id", "ig_media_id", "media_id", "story_fbid"]) { const q = u.searchParams.get(k); if (q) ids.add(q); }
          const m = u.pathname.match(/\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]{5,})/);
          if (m && /instagram\.com$/.test(u.hostname)) codes.add(m[1]!);
        } catch { /* не адреса */ }
      }
      return;
    }
    if (Array.isArray(v)) { v.forEach((x) => visit(x, key, depth + 1)); return; }
    if (typeof v === "object") for (const [k, x] of Object.entries(v as Record<string, unknown>)) visit(x, k, depth + 1);
  };
  visit(atts, "", 0);
  return { ...(ids.size ? { shareIds: [...ids] } : {}), ...(codes.size ? { shortcodes: [...codes] } : {}) };
}

/**
 * Вкладення Zernio не завантажуємо (запис 37): зберігаємо адресу «zernio://…» з ID розмови, повідомлення й номера вкладення,
 * а показ іде через /api/media - CRM щоразу просить у Zernio свіже посилання.
 */
export function zernioAttachmentRef(conv: string, platformMessageId: string | null, index: number, accountId: string, snapshot: string | null) {
  const q = new URLSearchParams({ c: conv, a: accountId, i: String(index) });
  if (platformMessageId) q.set("m", platformMessageId);
  if (snapshot) q.set("u", snapshot);
  return `zernio://att?${q.toString()}`;
}

export function zernioAttachments(msg: unknown, conv: string, accountId: string) {
  const atts = (pick(msg, "attachments") ?? []) as any[];
  const pmid = str(pick(msg, "platformMessageId", "id"));
  return atts.map((a, i) => {
    const ot = String(pick(a, "originalType") ?? "").toLowerCase();
    const kind = ot.includes("story") || ot.includes("reel") || ot.includes("post") ? (String(pick(a, "type")) === "video" ? "video" as const : "image" as const) : attachmentKind(pick(a, "type", "mimeType"));
    return {
      kind, url: zernioAttachmentRef(conv, pmid, i, accountId, str(pick(a, "url", "payload.url", "previewUrl"))),
      mime: str(pick(a, "mimeType", "mime")), fileName: str(pick(a, "name", "fileName", "filename")),
    };
  });
}

export function parseZernio(body: any): ParsedWebhook {
  const eventType = String(pick(body, "event", "type") ?? "unknown");
  const d = pick(body, "data") ?? body;
  // Дані з документації Zernio (docs.zernio.com/webhooks/inbox): account.accountId, message.sender, conversation.participant*
  const accountExternalId = String(pick(d, "account.accountId", "accountId", "account_id", "account.id") ?? "unknown");
  const platform = platformOf(pick(d, "message.platform", "platform", "account.platform", "conversation.platform"));
  const base = { provider: "zernio" as const, platform, accountExternalId, accountName: str(pick(d, "account.name", "account.username")) };
  const conversationExternalId = String(pick(d, "conversationId", "conversation_id", "conversation.id", "message.conversationId") ?? "");
  const msg = pick(d, "message") ?? d;
  const messageId = str(pick(msg, "id", "messageId", "platformMessageId"));
  const externalEventId = String(pick(body, "id", "eventId", "event_id") ?? `${eventType}:${messageId ?? sha(JSON.stringify(body))}`);
  const msgSrc = (pick(d, "message") ?? d) as unknown;
  const directionRaw = String(pick(msgSrc, "direction") ?? "").toLowerCase();
  const isOutEvent = eventType === "message.sent" || directionRaw === "outgoing" || directionRaw === "out";
  // message.received: клієнт - message.sender. message.sent: sender - це НАШ акаунт, клієнт - у conversation.participant*
  const senderSrc = pick(msgSrc, "sender") ?? pick(d, "sender", "contact", "from");
  const partId = str(pick(d, "conversation.participantId", "conversation.participant.id", "participant.id", "participantId"));
  const partName = str(pick(d, "conversation.participantName", "conversation.participant.name", "participant.name", "participantName"));
  const partUser = str(pick(d, "conversation.participantUsername", "conversation.participant.username", "participant.username", "participantUsername"));
  const cleanName = (n: string | null) => (n && n.startsWith("@") ? null : n); // до першого повідомлення Zernio кладе @нік в participantName
  const partPic = str(pick(d, "conversation.participantPicture", "conversation.participant.picture", "participantPicture"));
  let contact: { externalUserId: string; username: string | null; displayName: string | null; phone: string | null; avatarUrl: string | null } | null = null;
  if (!isOutEvent && senderSrc) {
    contact = {
      externalUserId: String(pick(senderSrc, "id", "platformId", "psid", "igsid", "phoneNumber", "phone", "wa_id") ?? partId ?? ""),
      username: str(pick(senderSrc, "username", "handle")) ?? partUser ?? (partName?.startsWith("@") ? partName.slice(1) : null),
      displayName: cleanName(str(pick(senderSrc, "name", "displayName", "fullName"))) ?? cleanName(partName),
      phone: str(pick(senderSrc, "phoneNumber", "phone", "wa_id")),
      avatarUrl: str(pick(senderSrc, "picture", "profilePicture", "avatar", "profile_pic")) ?? partPic,
    };
  } else if (partId) {
    contact = {
      externalUserId: partId,
      username: partUser ?? (partName?.startsWith("@") ? partName.slice(1) : null),
      displayName: cleanName(partName),
      phone: platform === "whatsapp" ? partId : null,
      avatarUrl: partPic,
    };
  } else if (senderSrc && !isOutEvent) {
    contact = { externalUserId: String(pick(senderSrc, "id") ?? ""), username: str(pick(senderSrc, "username")), displayName: str(pick(senderSrc, "name")), phone: null, avatarUrl: str(pick(senderSrc, "picture")) };
  }
  const at = toDate(pick(msg, "createdAt", "timestamp", "sentAt") ?? pick(body, "timestamp"));
  const events: NormalizedEvent[] = [];

  if (eventType === "message.received" || eventType === "message.sent") {
    if (!messageId || !conversationExternalId) return { externalEventId, eventType, events: [{ kind: "ignored", reason: "no message id" }] };
    const out = isOutEvent;
    // metadata.standby - розмову зараз веде інший застосунок (наприклад, ManyChat). Документація Zernio: повідомлення клієнта все одно
    // приходить один раз, лише без автоматики Zernio, тому обробляємо його як звичайне (запис 128)
    // sentVia за документацією: human, api, broadcast, sequence, workflow, comment_automation, bulk-api; null = невідомо
    // api - відправлено з CRM; human або невідомо - з телефону; решта - автоматика (ChatPlace/розсилки)
    const sentVia = str(pick(msg, "sentVia", "sent_via", "source"));
    const senderType = !out ? "client" : sentVia === "api" ? "user" : sentVia && sentVia !== "human" ? "automation" : "native_app";
    const atts = (pick(msg, "attachments") ?? []) as any[];
    events.push({
      ...base, kind: "message", conversationExternalId, conversationKind: "direct",
      contact: contact && contact.externalUserId ? contact : null,
      message: {
        externalId: messageId, direction: out ? "out" : "in", senderType, text: str(pick(msg, "text", "content", "body")), sentAt: at,
        attachments: zernioAttachments({ ...(msg as object), attachments: atts }, conversationExternalId, accountExternalId),
        replyToExternalId: str(pick(msg, "replyTo", "reply_to.mid", "replyToId", "metadata.quotedMessageId")),
        meta: { ...(zernioShareMeta(msg) ?? {}), ...(str(pick(msg, "platformMessageId")) ? { platformMessageId: str(pick(msg, "platformMessageId")) } : {}),
          ...linksMeta(msg) },
      },
      referral: out ? null : zernioReferral(d) ?? zernioReferral(msg),
    });
  } else if (eventType === "message.edited") {
    if (messageId) events.push({ ...base, kind: "message_edited", conversationExternalId, externalId: messageId, platformMessageId: str(pick(msg, "platformMessageId")), text: str(pick(msg, "text")), at });
  } else if (eventType === "message.deleted") {
    if (messageId) events.push({ ...base, kind: "message_deleted", conversationExternalId, externalId: messageId, platformMessageId: str(pick(msg, "platformMessageId")), at });
  } else if (eventType === "referral.received" || eventType === "conversation.started") {
    const referral = zernioReferral(d);
    if (referral && contact?.externalUserId) events.push({ ...base, kind: "referral", conversationExternalId: conversationExternalId || null, contact, referral, at });
    else events.push({ kind: "ignored", reason: "no referral" });
  } else if (eventType === "reaction.received") {
    events.push(parseReaction(d, base, conversationExternalId, externalEventId, at, partId));
  } else if (eventType === "comment.received") {
    events.push(parseComment(d, base, at));
  } else {
    events.push({ kind: "ignored", reason: `event ${eventType}` });
  }
  return { externalEventId, eventType, events };
}

/**
 * Реакція (reaction.received): reaction {emoji, action added|removed, ID повідомлення, sender, час}.
 * Назви полів усередині reaction у документації не розписані - читаємо кілька варіантів [перевірити на живій події].
 */
function parseReaction(d: unknown, base: { provider: "zernio"; platform: Platform; accountExternalId: string; accountName: string | null }, conv: string, eventId: string, at: Date, participantId: string | null): NormalizedEvent {
  const r = pick(d, "reaction") ?? {};
  if (!conv) return { kind: "ignored", reason: "reaction without conversation" };
  const sender = pick(r, "sender", "from", "user") ?? pick(d, "sender");
  const senderId = str(pick(sender, "id")) ?? str(pick(r, "senderId", "userId"));
  const isOwn = pick(sender, "isOwnAccount") === true || pick(r, "direction") === "outgoing" || pick(r, "isFromMe") === true;
  const fromClient = !isOwn && (!senderId || !participantId || senderId === participantId);
  return {
    ...base, kind: "reaction", conversationExternalId: conv,
    targetExternalId: str(pick(r, "platformMessageId", "messageId", "message.platformMessageId", "message.id", "mid", "targetMessageId")),
    emoji: str(pick(r, "emoji", "reaction", "value")),
    removed: String(pick(r, "action") ?? "").toLowerCase() === "removed",
    fromClient,
    contact: fromClient && senderId ? { externalUserId: senderId, username: str(pick(sender, "username")), displayName: str(pick(sender, "name")), avatarUrl: str(pick(sender, "picture")) } : null,
    externalId: `reaction:${eventId}`, at: toDate(pick(r, "timestamp", "createdAt", "at"), at),
  };
}

/**
 * Коментар під постом/оголошенням (comment.received, документація Zernio):
 * comment {id, postId, platformPostId, text, author{id, username, name, picture, isOwnAccount}, isReply, parentCommentId, ad{id,title}},
 * post {id, platformPostId, content, imageUrl, permalink}.
 * Усі коментарі однієї людини в одному акаунті - одна «розмова» comments:<автор>, вона показується вкладкою «Коментарі».
 */
function parseComment(d: unknown, base: { provider: "zernio"; platform: Platform; accountExternalId: string; accountName: string | null }, fallbackAt: Date): NormalizedEvent {
  const c = pick(d, "comment") ?? d;
  const author = pick(c, "author") ?? pick(c, "from");
  const commentId = str(pick(c, "id", "commentId"));
  const authorId = str(pick(author, "id"));
  if (!commentId || !authorId) return { kind: "ignored", reason: "comment without id/author" };
  if (pick(author, "isOwnAccount") === true) return { kind: "ignored", reason: "own comment" };
  const postId = str(pick(c, "postId")) ?? str(pick(d, "post.id"));
  const platformPostId = str(pick(c, "platformPostId")) ?? str(pick(d, "post.platformPostId"));
  const ad = pick(c, "ad");
  const adId = str(pick(ad, "id"));
  const platform = platformOf(pick(c, "platform") ?? pick(d, "account.platform") ?? base.platform);
  const at = toDate(pick(c, "createdAt", "timestamp"), fallbackAt);
  const username = str(pick(author, "username"));
  return {
    ...base, platform, kind: "message", conversationExternalId: `comments:${authorId}`, conversationKind: "direct",
    contact: {
      externalUserId: authorId, username, displayName: str(pick(author, "name")),
      avatarUrl: str(pick(author, "picture", "profilePicture")),
    },
    message: {
      externalId: `comment:${commentId}`, direction: "in", senderType: "client", text: str(pick(c, "text", "message")), sentAt: at, attachments: [],
      meta: {
        type: "comment", commentId, postId, platformPostId,
        permalink: str(pick(d, "post.permalink")), postText: str(pick(d, "post.content")), imageUrl: str(pick(d, "post.imageUrl")),
        isReply: pick(c, "isReply") === true, parentCommentId: str(pick(c, "parentCommentId")),
        adId, adTitle: str(pick(ad, "title")),
      },
    },
    referral: adId ? { adId, adTitle: str(pick(ad, "title")), source: "ADS", ref: null, ctwaClid: null, campaignId: null, campaignName: null, adsetId: null, adsetName: null, adName: str(pick(ad, "title")), raw: ad } : null,
    inquiryHint: "comment",
  };
}
