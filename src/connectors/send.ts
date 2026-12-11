/**
 * Відправка повідомлень у месенджери через посередників.
 * Адреси API позначені [перевірити] - звірити з документацією під час підключення акаунтів.
 */
import type { Provider } from "./types";
import { getSecret } from "../lib/settings";

export type SendInput = { provider: Provider; accountExternalId: string; conversationExternalId: string; text: string | null; idempotencyKey?: string };
export type SendResult = { externalId: string };
export type CommentReplyInput = {
  provider: Provider; accountExternalId: string; mode: "public" | "private"; postId: string; commentId: string; text: string; idempotencyKey?: string;
};
export interface Sender {
  send(input: SendInput): Promise<SendResult>;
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

async function zernioSend(i: SendInput): Promise<SendResult> {
  const key = await zernioKey();
  // POST /v1/inbox/conversations/{conversationId}/messages {accountId, message} → data.messageId
  const res = await fetch(`${ZERNIO_V1}/inbox/conversations/${encodeURIComponent(i.conversationExternalId)}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", ...(i.idempotencyKey ? { "Idempotency-Key": i.idempotencyKey } : {}) },
    body: JSON.stringify({ accountId: i.accountExternalId, message: i.text }),
  });
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Zernio ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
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

/** Картка розмови Zernio: імʼя, @нік і аватарка співрозмовника (GET /v2/conversations/{id}) */
export type ZernioParticipant = { id: string | null; name: string | null; username: string | null; picture: string | null; platform: string | null };
export async function zernioConversationProfile(conversationId: string, accountId: string): Promise<ZernioParticipant | null> {
  const key = await getSecret("ZERNIO_API_KEY");
  if (!key) return null;
  const pickP = (b: any): ZernioParticipant => {
    const d = b?.data ?? b ?? {};
    const p0 = Array.isArray(d.participants) ? d.participants[0] : null;
    return {
      id: d.participantId ?? p0?.id ?? null, name: d.participantName ?? p0?.name ?? null, username: d.participantUsername ?? p0?.username ?? null,
      picture: d.participantPicture ?? null, platform: d.platform ?? null,
    };
  };
  const r2 = await fetch(`${ZERNIO_V2}/conversations/${encodeURIComponent(conversationId)}`, { headers: { Authorization: `Bearer ${key}` } }).catch(() => null);
  if (r2?.ok) return pickP(await r2.json().catch(() => null));
  // Запасний шлях: v1 (без аватарки)
  const r1 = await fetch(`${ZERNIO_V1}/inbox/conversations/${encodeURIComponent(conversationId)}?accountId=${encodeURIComponent(accountId)}`, { headers: { Authorization: `Bearer ${key}` } }).catch(() => null);
  if (r1?.ok) return pickP(await r1.json().catch(() => null));
  throw new Error(`Zernio: картку розмови не отримано (${r2?.status ?? "мережа"}/${r1?.status ?? "мережа"})`);
}

async function unipileSend(i: SendInput): Promise<SendResult> {
  const dsn = await getSecret("UNIPILE_DSN");
  const key = await getSecret("UNIPILE_API_KEY");
  if (!dsn || !key) throw new Error("Не задано DSN або токен Unipile (сторінка «Інтеграції»)");
  const form = new FormData();
  form.set("text", i.text ?? "");
  const res = await fetch(`https://${dsn.replace(/^https?:\/\//, "")}/api/v1/chats/${encodeURIComponent(i.conversationExternalId)}/messages`, {
    method: "POST", headers: { "X-API-KEY": key, accept: "application/json" }, body: form,
  });
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Unipile ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
  const id = body?.message_id ?? body?.provider_id ?? body?.id;
  if (!id) throw new Error("Unipile не повернув ID повідомлення");
  return { externalId: String(id) };
}

export const realSender: Sender = {
  async send(i) {
    if (i.provider === "zernio") return zernioSend(i);
    if (i.provider === "unipile") return unipileSend(i);
    throw new Error(`Відправка через ${i.provider} не підтримується`);
  },
  async replyComment(i) {
    if (i.provider === "zernio") return zernioReplyComment(i);
    throw new Error(`Відповідь на коментар через ${i.provider} не підтримується`);
  },
};

let current: Sender = realSender;
export const sender = () => current;
export const setSender = (s: Sender) => { current = s; };
