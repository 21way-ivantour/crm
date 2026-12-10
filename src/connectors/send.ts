/**
 * Відправка повідомлень у месенджери через посередників.
 * Адреси API позначені [перевірити] - звірити з документацією під час підключення акаунтів.
 */
import type { Provider } from "./types";
import { getSecret } from "../lib/settings";

export type SendInput = { provider: Provider; accountExternalId: string; conversationExternalId: string; text: string | null };
export type SendResult = { externalId: string };
export interface Sender { send(input: SendInput): Promise<SendResult> }

async function zernioSend(i: SendInput): Promise<SendResult> {
  const key = await getSecret("ZERNIO_API_KEY");
  if (!key) throw new Error("Не задано ключ API Zernio (сторінка «Інтеграції»)");
  // [перевірити] шлях і поля відповіді
  const res = await fetch(`https://zernio.com/api/v1/inbox/conversations/${encodeURIComponent(i.conversationExternalId)}/messages`, {
    method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ accountId: i.accountExternalId, message: i.text }),
  });
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Zernio ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
  const id = body?.messageId ?? body?.data?.messageId ?? body?.id ?? body?.message?.id;
  if (!id) throw new Error("Zernio не повернув ID повідомлення");
  return { externalId: String(id) };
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
};

let current: Sender = realSender;
export const sender = () => current;
export const setSender = (s: Sender) => { current = s; };
