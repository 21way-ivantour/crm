/**
 * Показ вкладень без зберігання (запис 37): CRM пам'ятає лише адресу у посередника, а файл щоразу бере в нього
 * і передає в браузер потоком. Браузер кешує картинку на годину, сервер CRM нічого не записує на диск.
 */
import { eq } from "drizzle-orm";
import { db, schema } from "../db/client";
import { storage } from "../lib/storage";
import { zernioAttachmentUrl } from "../connectors/send";
import { unipileFetch } from "../connectors/unipileApi";
import { canUseChannel, type Permissions } from "../lib/permissions";
import { notFound } from "../lib/errors";

const MAX_BYTES = 60 * 1024 * 1024;
/** Свіжі посилання Zernio живуть недовго - кешуємо в памʼяті на 10 хвилин */
const urlCache = new Map<string, { at: number; url: string }>();

function passThrough(res: Response, fallbackType: string | null): Response {
  const len = Number(res.headers.get("content-length") ?? 0);
  if (!res.ok || !res.body || len > MAX_BYTES) return new Response(null, { status: 404 });
  return new Response(res.body, {
    headers: {
      "Content-Type": res.headers.get("content-type") ?? fallbackType ?? "application/octet-stream",
      "Cache-Control": "private, max-age=3600",
      ...(len ? { "Content-Length": String(len) } : {}),
    },
  });
}

async function zernioStream(ref: string, mime: string | null): Promise<Response> {
  const q = new URL(ref.replace(/^zernio:\/\//, "https://x/")).searchParams;
  const c = q.get("c"), m = q.get("m"), a = q.get("a"), i = Number(q.get("i") ?? 0), snap = q.get("u");
  if (c && m && a) {
    const k = `${c}|${m}|${i}`;
    let url = urlCache.get(k)?.at && Date.now() - urlCache.get(k)!.at < 600_000 ? urlCache.get(k)!.url : null;
    if (!url) {
      url = await zernioAttachmentUrl(c, m, i, a).catch(() => null);
      if (url) urlCache.set(k, { at: Date.now(), url });
    }
    if (url) {
      const r = await fetch(url).catch(() => null);
      if (r?.ok) return passThrough(r, mime);
    }
  }
  if (snap) {
    const r = await fetch(snap).catch(() => null);
    if (r?.ok) return passThrough(r, mime);
  }
  return new Response(null, { status: 404 });
}

async function unipileStream(ref: string, mime: string | null): Promise<Response> {
  const [acc, chat, msg, att] = ref.slice("unipile2://".length).split("/").map(decodeURIComponent);
  if (!acc || !chat || !msg || !att) return new Response(null, { status: 404 });
  const r = await unipileFetch(`/${encodeURIComponent(acc)}/chats/${encodeURIComponent(chat)}/messages/${encodeURIComponent(msg)}/attachments/${encodeURIComponent(att)}`, { headers: { accept: "*/*" } }).catch(() => null);
  return r ? passThrough(r, mime) : new Response(null, { status: 404 });
}

export async function attachmentResponse(user: { permissions: Permissions }, attachmentId: string): Promise<Response> {
  const a = await db.query.attachments.findFirst({ where: eq(schema.attachments.id, attachmentId) });
  if (!a?.messageId) throw notFound("Файл");
  const m = await db.query.messages.findFirst({ where: eq(schema.messages.id, a.messageId), columns: { conversationId: true } });
  const conv = m ? await db.query.conversations.findFirst({ where: eq(schema.conversations.id, m.conversationId), columns: { channelAccountId: true } }) : null;
  if (!conv || !canUseChannel(user.permissions, conv.channelAccountId)) throw notFound("Файл");
  return attachmentStream(a);
}

/** Сам файл вкладення (без перевірки прав) - для показу і для маленьких копій превʼю (запис 119) */
export async function attachmentStream(a: typeof schema.attachments.$inferSelect): Promise<Response> {
  if (a.storageKey) {
    const data = await storage().get(a.storageKey);
    return new Response(new Uint8Array(data), { headers: { "Content-Type": a.mime ?? "application/octet-stream", "Cache-Control": "private, max-age=3600" } });
  }
  const ref = a.originalUrl ?? "";
  if (ref.startsWith("zernio://")) return zernioStream(ref, a.mime);
  if (ref.startsWith("unipile2://")) return unipileStream(ref, a.mime);
  if (/^https:\/\//.test(ref)) {
    const r = await fetch(ref).catch(() => null);
    return r ? passThrough(r, a.mime) : new Response(null, { status: 404 });
  }
  return new Response(null, { status: 404 });
}

export async function telegramAvatarResponse(accountExternalId: string, userId: string): Promise<Response> {
  const r = await unipileFetch(`/${encodeURIComponent(accountExternalId)}/users/${encodeURIComponent(userId)}/picture`, { headers: { accept: "*/*" } }).catch(() => null);
  if (!r?.ok) return new Response(null, { status: 404, headers: { "Cache-Control": "private, max-age=3600" } });
  const res = passThrough(r, "image/jpeg");
  res.headers.set("Cache-Control", "private, max-age=86400");
  return res;
}
