/**
 * Відправка повідомлень у месенджери через посередників.
 * Адреси API позначені [перевірити] - звірити з документацією під час підключення акаунтів.
 */
import type { Provider } from "./types";
import { getSecret } from "../lib/settings";
import { zernioReferral } from "./zernio";
import { unipileSendFileV2, unipileSendV2 } from "./unipileApi";
import type { Referral } from "../domain/touchpoints";

export type SendInput = { provider: Provider; accountExternalId: string; conversationExternalId: string; text: string | null; idempotencyKey?: string; replyTo?: string | null };
export type SendResult = { externalId: string };
export type CommentReplyInput = {
  provider: Provider; accountExternalId: string; mode: "public" | "private"; postId: string; commentId: string; text: string; idempotencyKey?: string;
};
export type FileInput = { provider: Provider; accountExternalId: string; conversationExternalId: string; caption: string | null; file: { data: Buffer; name: string; type: string }; idempotencyKey?: string; replyTo?: string | null };
export type FileResult = SendResult & { url: string | null };
export interface Sender {
  send(input: SendInput): Promise<SendResult>;
  sendFile?(input: FileInput): Promise<FileResult>;
  replyComment?(input: CommentReplyInput): Promise<SendResult>;
}

/** Адреси API Zernio (docs.zernio.com): v1 - inbox (повідомлення, коментарі), v2 - картка розмови з аватаркою */
export const ZERNIO_V1 = "https://zernio.com/api/v1";
export const ZERNIO_V2 = "https://api.zernio.com/v2";

async function zernioKey() {
  const key = await getSecret("ZERNIO_API_KEY");
  if (!key) throw new Error("Не задано ключ API Zernio (сторінка «Інтеграції»)");
  return key;
}

/**
 * POST /v1/inbox/conversations/{conversationId}/messages {accountId, message, replyTo?} → data.messageId.
 * replyTo - цитата вибраного повідомлення (WhatsApp, Messenger, Telegram). Якщо месенджер її не прийняв (4xx - нічого не надіслано),
 * повідомлення йде без цитати: краще відповідь без неї, ніж жодної.
 */
async function zernioPost(i: { accountExternalId: string; conversationExternalId: string; idempotencyKey?: string; replyTo?: string | null }, payload: Record<string, unknown>): Promise<any> {
  const key = await zernioKey();
  const post = (extra: Record<string, unknown>, suffix: string) => fetch(`${ZERNIO_V1}/inbox/conversations/${encodeURIComponent(i.conversationExternalId)}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", ...(i.idempotencyKey ? { "Idempotency-Key": `${i.idempotencyKey}${suffix}` } : {}) },
    body: JSON.stringify({ accountId: i.accountExternalId, ...payload, ...extra }),
  });
  let res = await post(i.replyTo ? { replyTo: i.replyTo } : {}, "");
  if (i.replyTo && [400, 404, 422].includes(res.status)) res = await post({}, "-plain");
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Zernio ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
  return body;
}

async function zernioSend(i: SendInput): Promise<SendResult> {
  const body = await zernioPost(i, { message: i.text });
  const id = body?.messageId ?? body?.data?.messageId ?? body?.id ?? body?.message?.id;
  if (!id) throw new Error("Zernio не повернув ID повідомлення");
  return { externalId: String(id) };
}

/**
 * Відповідь на коментар (запис 36):
 * публічно - POST /v1/inbox/comments/{postId} {accountId, message, commentId} → data.commentId;
 * в особисті - POST /v1/inbox/comments/{postId}/{commentId}/private-reply {accountId, message} → messageId
 * (лише Instagram і Facebook, один раз на коментар, протягом 7 днів).
 */
async function zernioReplyComment(i: CommentReplyInput): Promise<SendResult> {
  const key = await zernioKey();
  const base = `${ZERNIO_V1}/inbox/comments/${encodeURIComponent(i.postId)}`;
  const url = i.mode === "public" ? base : `${base}/${encodeURIComponent(i.commentId)}/private-reply`;
  const payload = i.mode === "public" ? { accountId: i.accountExternalId, message: i.text, commentId: i.commentId } : { accountId: i.accountExternalId, message: i.text };
  const res = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", ...(i.idempotencyKey ? { "Idempotency-Key": i.idempotencyKey } : {}) },
    body: JSON.stringify(payload),
  });
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Zernio ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
  const id = body?.data?.commentId ?? body?.messageId ?? body?.data?.messageId ?? body?.commentId ?? body?.id;
  return { externalId: String(id ?? `reply:${i.commentId}:${Date.now()}`) };
}

/** Картка розмови Zernio: імʼя, @нік, аватарка і рекламне джерело (adAttribution, metadata meta_ad_*) */
export type ZernioParticipant = { id: string | null; name: string | null; username: string | null; picture: string | null; platform: string | null };
export type ZernioCard = ZernioParticipant & { referral: Referral | null; raw: unknown };
export async function zernioConversationCard(conversationId: string, accountId: string): Promise<ZernioCard | null> {
  const key = await getSecret("ZERNIO_API_KEY");
  if (!key) return null;
  const pickP = (b: any): ZernioCard => {
    const d = b?.data ?? b ?? {};
    const p0 = Array.isArray(d.participants) ? d.participants[0] : null;
    return {
      id: d.participantId ?? p0?.id ?? null, name: d.participantName ?? p0?.name ?? null, username: d.participantUsername ?? p0?.username ?? null,
      picture: d.participantPicture ?? null, platform: d.platform ?? null, referral: zernioReferral(d), raw: d,
    };
  };
  const h = { headers: { Authorization: `Bearer ${key}` } };
  const r2 = await fetch(`${ZERNIO_V2}/conversations/${encodeURIComponent(conversationId)}`, h).catch(() => null);
  const c2 = r2?.ok ? pickP(await r2.json().catch(() => null)) : null;
  // v1 - документована картка з adAttribution і metadata; v2 дає аватарку
  if (c2 && c2.referral && c2.picture) return c2;
  const r1 = await fetch(`${ZERNIO_V1}/inbox/conversations/${encodeURIComponent(conversationId)}?accountId=${encodeURIComponent(accountId)}`, h).catch(() => null);
  const c1 = r1?.ok ? pickP(await r1.json().catch(() => null)) : null;
  if (!c1 && !c2) throw new Error(`Zernio: картку розмови не отримано (${r2?.status ?? "мережа"}/${r1?.status ?? "мережа"})`);
  return {
    id: c2?.id ?? c1?.id ?? null, name: c2?.name ?? c1?.name ?? null, username: c2?.username ?? c1?.username ?? null,
    picture: c2?.picture ?? c1?.picture ?? null, platform: c2?.platform ?? c1?.platform ?? null,
    referral: c1?.referral ?? c2?.referral ?? null, raw: c1?.raw ?? c2?.raw,
  };
}
/** Сумісність: стара назва */
export const zernioConversationProfile = zernioConversationCard;

/** Повідомлення розмови Zernio (до 500 останніх на розмову для Instagram), від нових до старих */
export async function zernioListMessages(conversationId: string, accountId: string, cursor: string | null) {
  const key = await zernioKey();
  const q = new URLSearchParams({ accountId, limit: "100", sortOrder: "desc" });
  if (cursor) q.set("cursor", cursor);
  const res = await fetch(`${ZERNIO_V1}/inbox/conversations/${encodeURIComponent(conversationId)}/messages?${q}`, { headers: { Authorization: `Bearer ${key}` } });
  const b: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Zernio ${res.status}: ${JSON.stringify(b).slice(0, 300)}`);
  return { items: (b?.messages ?? b?.data ?? []) as any[], next: (b?.pagination?.nextCursor ?? null) as string | null };
}

/** Список розмов акаунта Zernio */
export async function zernioListConversations(accountId: string, cursor: string | null) {
  const key = await zernioKey();
  const q = new URLSearchParams({ accountId, limit: "100" });
  if (cursor) q.set("cursor", cursor);
  const res = await fetch(`${ZERNIO_V1}/inbox/conversations?${q}`, { headers: { Authorization: `Bearer ${key}` } });
  const b: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Zernio ${res.status}: ${JSON.stringify(b).slice(0, 300)}`);
  return { items: (b?.data ?? []) as any[], next: (b?.pagination?.nextCursor ?? null) as string | null };
}

/** Оголошення з рекламних кабінетів, підключених у Zernio (source=all - разом зі створеними поза Zernio), сторінками до 500 */
export async function zernioListAds(page: number, dateStart: string, dateEnd: string) {
  const key = await zernioKey();
  const q = new URLSearchParams({ source: "all", page: String(page), limit: "500", dateStart, dateEnd });
  const res = await fetch(`${ZERNIO_V1}/ads?${q}`, { headers: { Authorization: `Bearer ${key}` } });
  const b: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Zernio ${res.status}: ${JSON.stringify(b).slice(0, 300)}`);
  const items = (b?.ads ?? b?.data ?? []) as any[];
  const pages = Number(b?.pagination?.pages ?? 1);
  return { items, more: page < pages && items.length > 0 };
}

/** Розпочаті переписки з actions Meta (onsite_conversion.messaging_conversation_started_7d) [перевірити на живих даних] */
export function conversationsFromActions(actions: unknown): number {
  if (!actions) return 0;
  const n = (v: unknown) => Number((v as any)?.value ?? v ?? 0) || 0;
  let best = 0;
  if (Array.isArray(actions)) {
    for (const a of actions) if (String(a?.action_type ?? a?.type ?? "").includes("messaging_conversation_started")) best = Math.max(best, n(a));
  } else if (typeof actions === "object") {
    for (const [k, v] of Object.entries(actions as Record<string, unknown>)) if (k.includes("messaging_conversation_started")) best = Math.max(best, n(v));
  }
  return Math.round(best);
}

export type AdDay = { date: string; spend: number; impressions: number; clicks: number; reach: number; conversations: number };

/** Метрики оголошення по днях: GET /v1/ads/{adId}/analytics → analytics.daily[{date, spend, impressions, clicks, reach, actions}] */
export async function zernioAdDaily(adId: string): Promise<AdDay[] | null> {
  const key = await zernioKey();
  const res = await fetch(`${ZERNIO_V1}/ads/${encodeURIComponent(adId)}/analytics`, { headers: { Authorization: `Bearer ${key}` } });
  if (res.status === 404) return null;
  const b: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Zernio ${res.status}: ${JSON.stringify(b).slice(0, 300)}`);
  const daily = (b?.analytics?.daily ?? b?.data?.analytics?.daily ?? b?.daily ?? []) as any[];
  const n = (v: unknown) => Number(v ?? 0) || 0;
  return daily.filter((d) => d?.date).map((d) => ({
    date: String(d.date).slice(0, 10), spend: n(d.spend), impressions: Math.round(n(d.impressions)), clicks: Math.round(n(d.clicks)), reach: Math.round(n(d.reach)),
    conversations: conversationsFromActions(d.actions),
  }));
}

/**
 * Унікальне охоплення і частота за період (запис 111): GET /v1/ads/insights?accountId=&objectId=&level=&fields=…&fromDate=&toDate=&timeIncrement=all_days.
 * accountId - підключений акаунт Zernio (ad.accountId), objectId - id кампанії / групи / оголошення Meta.
 */
export async function zernioInsights(accountId: string, objectId: string, level: "campaign" | "adset" | "ad" | "account", from: string, to: string):
  Promise<{ reach: number; frequency: number; impressions: number; spend: number; clicks: number; conversations: number } | null> {
  const key = await zernioKey();
  const q = new URLSearchParams({ accountId, objectId, level, fields: "reach,frequency,impressions,spend,clicks,ctr,actions", fromDate: from, toDate: to, timeIncrement: "all_days" });
  const res = await fetch(`${ZERNIO_V1}/ads/insights?${q}`, { headers: { Authorization: `Bearer ${key}` } });
  if (!res.ok) return null;
  const b: any = await res.json().catch(() => ({}));
  const rows = (b?.data ?? b?.insights ?? []) as any[];
  if (!rows.length) return null;
  const n = (v: unknown) => Number(v ?? 0) || 0;
  const r = rows[0];
  return { reach: Math.round(n(r.reach)), frequency: n(r.frequency), impressions: Math.round(n(r.impressions)), spend: n(r.spend), clicks: Math.round(n(r.clicks)), conversations: conversationsFromActions(r.actions) };
}

export type InsightRow = {
  adId: string; adName: string | null; adsetId: string | null; adsetName: string | null; campaignId: string | null; campaignName: string | null;
  date: string; spend: number; impressions: number; clicks: number; reach: number; conversations: number;
};

/**
 * Живі дані рекламного кабінету по днях і оголошеннях (запис 151): той самий /v1/ads/insights, але на весь кабінет (objectId = act_…).
 * На відміну від /ads і /ads/{id}/analytics, які Zernio оновлює за своїм розкладом, цей запит іде в Meta одразу.
 */
export async function zernioInsightsDaily(accountId: string, objectId: string, from: string, to: string): Promise<InsightRow[]> {
  const key = await zernioKey();
  const out: InsightRow[] = [];
  const n = (v: unknown) => Number(v ?? 0) || 0;
  const s = (v: unknown) => (v == null || v === "" ? null : String(v));
  let after: string | null = null;
  for (let page = 0; page < 40; page++) {
    const q = new URLSearchParams({
      accountId, objectId, level: "ad", fromDate: from, toDate: to, timeIncrement: "1", limit: "200",
      fields: "ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,spend,impressions,clicks,reach,actions", ...(after ? { after } : {}),
    });
    const res: Response = await fetch(`${ZERNIO_V1}/ads/insights?${q}`, { headers: { Authorization: `Bearer ${key}` } });
    const b: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Zernio ${res.status}: ${JSON.stringify(b).slice(0, 300)}`);
    for (const r of (b?.data ?? b?.insights ?? []) as any[]) {
      if (!r?.ad_id || !r?.date_start) continue;
      out.push({
        adId: String(r.ad_id), adName: s(r.ad_name), adsetId: s(r.adset_id), adsetName: s(r.adset_name), campaignId: s(r.campaign_id), campaignName: s(r.campaign_name),
        date: String(r.date_start).slice(0, 10), spend: n(r.spend), impressions: Math.round(n(r.impressions)), clicks: Math.round(n(r.clicks)), reach: Math.round(n(r.reach)),
        conversations: conversationsFromActions(r.actions),
      });
    }
    const next = s(b?.paging?.after ?? b?.paging?.cursors?.after);
    if (!next || next === after || !(b?.data ?? []).length || (b?.paging && "next" in b.paging && !b.paging.next)) break;
    after = next;
  }
  return out;
}

/** Одне оголошення наживо з Meta, навіть якщо Zernio його ще не синхронізував: GET /v1/ads/{adId}?accountId= */
export async function zernioAdLive(adId: string, accountId: string): Promise<any | null> {
  const key = await zernioKey();
  const res = await fetch(`${ZERNIO_V1}/ads/${encodeURIComponent(adId)}?${new URLSearchParams({ accountId })}`, { headers: { Authorization: `Bearer ${key}` } });
  if (!res.ok) { if (res.status === 429 || res.status >= 500 && res.status !== 501) throw new Error(`Zernio ${res.status}`); return null; }
  const b: any = await res.json().catch(() => null);
  return b?.ad ?? b?.data?.ad ?? b?.data ?? null;
}

/** Свіже посилання на вкладення Zernio (Instagram/Facebook підписують посилання і обмежують їх у часі) */
export async function zernioAttachmentUrl(conversationId: string, messageId: string, index: number, accountId: string): Promise<string | null> {
  const key = await zernioKey();
  const res = await fetch(`${ZERNIO_V1}/inbox/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}/attachments/${index}?accountId=${encodeURIComponent(accountId)}&format=json`,
    { headers: { Authorization: `Bearer ${key}` } });
  if (!res.ok) return null;
  const b: any = await res.json().catch(() => null);
  return b?.url ?? b?.data?.url ?? null;
}

export const fileKind = (type: string): "image" | "video" | "audio" | "file" =>
  type.startsWith("image/") ? "image" : type.startsWith("video/") ? "video" : type.startsWith("audio/") ? "audio" : "file";

/**
 * Файл через Zernio (запис 64): POST /v1/media/upload-direct (multipart, поле file [перевірити]) → тимчасове посилання на 7 днів,
 * далі звичайне повідомлення з attachmentUrl і attachmentType. Самі файли CRM не зберігає.
 */
async function zernioSendFile(i: FileInput): Promise<FileResult> {
  const key = await zernioKey();
  const fd = new FormData();
  fd.set("file", new Blob([new Uint8Array(i.file.data)], { type: i.file.type }), i.file.name);
  const up = await fetch(`${ZERNIO_V1}/media/upload-direct`, { method: "POST", headers: { Authorization: `Bearer ${key}` }, body: fd });
  const ub: any = await up.json().catch(() => ({}));
  if (!up.ok) throw new Error(up.status === 413 ? "Файл завеликий для Instagram/Facebook (до 4,5 МБ)" : `Zernio ${up.status}: ${JSON.stringify(ub).slice(0, 300)}`);
  const url = ub?.url ?? ub?.data?.url;
  if (!url) throw new Error("Zernio не повернув посилання на файл");
  const body = await zernioPost(i, { ...(i.caption ? { message: i.caption } : {}), attachmentUrl: url, attachmentType: fileKind(i.file.type), attachmentName: i.file.name });
  const id = body?.messageId ?? body?.data?.messageId ?? body?.id ?? body?.message?.id;
  return { externalId: String(id ?? `file:${Date.now()}`), url };
}

async function unipileSendFile(i: FileInput): Promise<FileResult> {
  return { externalId: await unipileSendFileV2(i.accountExternalId, i.conversationExternalId, i.caption, i.file, i.replyTo), url: null };
}

async function unipileSend(i: SendInput): Promise<SendResult> {
  return { externalId: await unipileSendV2(i.accountExternalId, i.conversationExternalId, i.text, i.replyTo) };
}

export const realSender: Sender = {
  async send(i) {
    if (i.provider === "zernio") return zernioSend(i);
    if (i.provider === "unipile") return unipileSend(i);
    throw new Error(`Відправка через ${i.provider} не підтримується`);
  },
  async sendFile(i) {
    if (i.provider === "zernio") return zernioSendFile(i);
    if (i.provider === "unipile") return unipileSendFile(i);
    throw new Error(`Файли через ${i.provider} не підтримуються`);
  },
  async replyComment(i) {
    if (i.provider === "zernio") return zernioReplyComment(i);
    throw new Error(`Відповідь на коментар через ${i.provider} не підтримується`);
  },
};

let current: Sender = realSender;
export const sender = () => current;
export const setSender = (s: Sender) => { current = s; };
