/**
 * Unipile API v2 (developer.unipile.com/v2.0): особисті Telegram-акаунти менеджерів (запис 40).
 * Адреса одна для всіх - https://api.unipile.com/v2, ключ у заголовку X-API-KEY. DSN у v2 не потрібен.
 * Вебхук v2: тіло - подія {id, type, account_id, account_provider, payload}, підпис у заголовку unipile-signature (t=…,v0=…).
 */
import { createHmac } from "node:crypto";
import { getSecret } from "../lib/settings";
import { pick, safeEqual, str } from "./util";

export const UNIPILE_V2 = "https://api.unipile.com/v2";

/** Події, на які підписується вебхук CRM */
export const UNIPILE_EVENTS = [
  "message.new", "message.update", "message.delete", "message.reaction.new", "chat.update",
  "account.status.running", "account.status.disconnected", "account.status.errored",
];

async function key() {
  const k = await getSecret("UNIPILE_API_KEY");
  if (!k) throw new Error("Не задано ключ API Unipile (сторінка «Інтеграції»)");
  return k;
}

export async function unipileFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(`${UNIPILE_V2}${path}`, {
    ...init,
    headers: { "X-API-KEY": await key(), accept: "application/json", ...(init.body ? { "Content-Type": "application/json" } : {}), ...(init.headers ?? {}) },
  });
  return res;
}

async function json(path: string, init: RequestInit = {}) {
  const res = await unipileFetch(path, init);
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Unipile ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
  return body;
}

const enc = encodeURIComponent;

/** Підпис із міткою часу старшою за 3 доби - це повтор старого запиту, а не нова подія (справжні повтори приходять протягом годин) */
const SIGNATURE_MAX_AGE_MS = 3 * 86_400_000;
function tooOld(t: string) {
  const n = Number(t);
  if (!Number.isFinite(n) || n <= 0) return false;
  return Date.now() - (n < 1e12 ? n * 1000 : n) > SIGNATURE_MAX_AGE_MS;
}

/** Підпис вебхука v2: HMAC-SHA256(secret, `${t}.${rawBody}`) у hex, заголовок `unipile-signature: t=<час>,v0=<hex>` */
export function verifyUnipileSignature(raw: string, header: string | null, secret: string | undefined): boolean {
  if (!secret || !header) return false;
  const parts = Object.fromEntries(header.split(",").map((p) => p.trim().split("=", 2) as [string, string]));
  const t = parts.t;
  const sigs = header.split(",").map((p) => p.trim()).filter((p) => p.startsWith("v0=")).map((p) => p.slice(3));
  if (!t || !sigs.length || tooOld(t)) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${raw}`).digest("hex");
  return sigs.some((s) => safeEqual(s, expected));
}

export type UnipileUser = { id: string; name: string | null; username: string | null; picture: string | null; phone: string | null };
export type ChatInfo = { kind: "direct" | "group" | "channel"; title: string | null; counterpart: UnipileUser | null };

export function userFrom(u: any): UnipileUser | null {
  const id = str(pick(u, "id", "provider_id"));
  if (!id) return null;
  const name = str(pick(u, "display_name", "name")) ?? ([str(pick(u, "first_name")), str(pick(u, "last_name"))].filter(Boolean).join(" ") || null);
  return {
    id, name, username: str(pick(u, "public_identifier", "username")),
    picture: str(pick(u, "public_picture_url")),
    phone: str(pick(u, "phone", "phone_number", "specifics.phone_number")),
  };
}

/** Тип чату і співрозмовник (для особистого діалогу) */
export async function unipileChatInfo(accountId: string, chatId: string): Promise<ChatInfo> {
  const c = await json(`/${enc(accountId)}/chats/${enc(chatId)}`);
  const chat = c?.data ?? c;
  const kind = chat?.is_channel || chat?.type === "channel" ? "channel" : chat?.is_group || chat?.type === "group" ? "group" : "direct";
  let counterpart: UnipileUser | null = null;
  if (kind === "direct") {
    const uid = str(pick(chat, "user_id", "attendee_provider_id"));
    if (uid) {
      const u = await json(`/${enc(accountId)}/users/${enc(uid)}`).catch(() => null);
      counterpart = userFrom(u?.data ?? u) ?? { id: uid, name: str(chat?.name), username: null, picture: null, phone: null };
    }
  }
  return { kind, title: str(chat?.name), counterpart };
}

export async function unipileListChats(accountId: string, cursor: string | null) {
  const q = new URLSearchParams({ limit: "50" });
  if (cursor) q.set("cursor", cursor);
  const b = await json(`/${enc(accountId)}/chats?${q}`);
  return { items: (b?.data ?? []) as any[], next: str(b?.next_cursor ?? b?.cursor) };
}

export async function unipileListMessages(accountId: string, chatId: string, cursor: string | null) {
  const q = new URLSearchParams({ limit: "100" });
  if (cursor) q.set("cursor", cursor);
  const b = await json(`/${enc(accountId)}/chats/${enc(chatId)}/messages?${q}`);
  return { items: (b?.data ?? []) as any[], next: str(b?.next_cursor ?? b?.cursor) };
}

/** quote_id - відповідь на вибране повідомлення. Не прийняв (4xx - нічого не надіслано) - шлемо без цитати */
async function sendV2(accountId: string, chatId: string, body: Record<string, unknown>, quoteId?: string | null) {
  const url = `/${enc(accountId)}/chats/${enc(chatId)}/messages/send`;
  const plain = () => json(url, { method: "POST", body: JSON.stringify(body) });
  if (!quoteId) return plain();
  return json(url, { method: "POST", body: JSON.stringify({ ...body, quote_id: quoteId }) })
    .catch((e) => { if (/^Unipile (400|404|422)/.test(String((e as Error).message))) return plain(); throw e; });
}

export async function unipileSendV2(accountId: string, chatId: string, text: string | null, quoteId?: string | null) {
  const b = await sendV2(accountId, chatId, { text: text ?? "" }, quoteId);
  const id = b?.message_id ?? b?.id ?? b?.data?.id ?? b?.data?.message_id ?? b?.provider_id;
  if (!id) throw new Error("Unipile не повернув ID повідомлення");
  return String(id);
}

/**
 * Файл у Telegram (запис 64): base64 у JSON. Фото й відео - медіа з прев'ю, решта - документом (send_mode: file).
 * Документи і фото в одному повідомленні Telegram не приймає - тому один файл на повідомлення.
 */
export async function unipileSendFileV2(accountId: string, chatId: string, caption: string | null, file: { data: Buffer; name: string; type: string }, quoteId?: string | null) {
  const media = file.type.startsWith("image/") || file.type.startsWith("video/");
  const attachment = { content: file.data.toString("base64"), content_type: file.type || "application/octet-stream", filename: file.name, ...(media ? {} : { send_mode: "file" }) };
  const b = await sendV2(accountId, chatId, { text: caption ?? "", attachments: [attachment] }, quoteId);
  const id = b?.message_id ?? b?.id ?? b?.data?.id ?? b?.data?.message_id ?? b?.provider_id;
  if (!id) throw new Error("Unipile не повернув ID повідомлення");
  return String(id);
}

export async function unipileListAccounts() {
  const out: any[] = [];
  for (let offset = 0; offset < 500; offset += 50) {
    const b = await json(`/accounts/?provider=telegram&limit=50&offset=${offset}`);
    out.push(...(b?.data ?? []));
    if (!b?.has_more) break;
  }
  return out.map((a) => ({ id: String(a.id), name: str(a.name) ?? String(a.id), status: str(a.status), provider: String(a.provider ?? "telegram").toLowerCase(), initialSync: str(a?.initial_sync?.status) }));
}

export async function unipileListWebhooks(): Promise<{ id: string; url: string }[]> {
  const b = await json(`/webhooks/endpoints/`);
  return ((b?.data ?? []) as any[]).filter((w) => w?.id && typeof w?.url === "string").map((w) => ({ id: String(w.id), url: w.url }));
}

export async function unipileDeleteWebhook(id: string) {
  const res = await unipileFetch(`/webhooks/endpoints/${enc(id)}`, { method: "DELETE" });
  if (!res.ok && res.status !== 404) throw new Error(`Unipile ${res.status}: вебхук не видалено`);
}

/** Створює вебхук у Unipile на адресу CRM і повертає секрет для перевірки підпису */
export async function unipileCreateWebhook(url: string) {
  const list = await json(`/webhooks/endpoints/`).catch(() => null);
  for (const w of (list?.data ?? []) as any[]) {
    // Старий вебхук CRM на ту саму адресу - видаляємо, щоб події не дублювались
    if (typeof w?.url === "string" && w.url.split("?")[0] === url.split("?")[0] && w.id) {
      await unipileFetch(`/webhooks/endpoints/${enc(w.id)}`, { method: "DELETE" }).catch(() => null);
    }
  }
  const b = await json(`/webhooks/endpoints/`, { method: "POST", body: JSON.stringify({ url, trigger_events: UNIPILE_EVENTS, description: "CRM 21° WAY" }) });
  const secret = str(b?.secret ?? b?.data?.secret);
  if (!secret) throw new Error("Unipile не повернув секрет вебхука");
  return { id: str(b?.id ?? b?.data?.id), secret };
}

/** Змінити своє повідомлення в Telegram (запис 57, docs telegram-edit-delete-messages) */
export async function unipileModifyMessage(accountId: string, chatId: string, messageId: string, text: string) {
  return json(`/${enc(accountId)}/chats/${enc(chatId)}/messages/${enc(messageId)}/modify`, { method: "POST", body: JSON.stringify({ text }) });
}

/** Видалити повідомлення в Telegram «для всіх» */
export async function unipileDeleteMessage(accountId: string, chatId: string, messageId: string) {
  const res = await unipileFetch(`/${enc(accountId)}/chats/${enc(chatId)}/messages/${enc(messageId)}`, { method: "DELETE" });
  if (!res.ok && res.status !== 404) throw new Error(`Unipile ${res.status}: ${(await res.text().catch(() => "")).slice(0, 300)}`);
}

/** Прочитано в CRM → прочитано в Telegram: останнє вхідне повідомлення і сам чат (docs telegram-handle-read-status) */
export async function unipileMarkRead(accountId: string, chatId: string, lastInboundMessageId: string | null) {
  if (lastInboundMessageId) await unipileFetch(`/${enc(accountId)}/chats/${enc(chatId)}/messages/${enc(lastInboundMessageId)}/read`, { method: "POST" }).catch(() => null);
  await unipileFetch(`/${enc(accountId)}/chats/${enc(chatId)}`, { method: "PATCH", body: JSON.stringify({ read_status: true }) }).catch(() => null);
}
