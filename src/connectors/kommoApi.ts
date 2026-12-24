/**
 * Kommo REST API v4 (developers.kommo.com): лише читання - угоди, контакти, користувачі, час повідомлень і тексти чатів.
 * Адреса акаунта і довгостроковий токен Михаил вводить сам на сторінці «Інтеграції» (у базі - зашифровано).
 * Обмеження Kommo - до 7 запитів на секунду, тому між запитами пауза.
 */
import { getSecret } from "../lib/settings";

export type KommoField = { field_id: number; field_name?: string; field_code?: string | null; values: { value: unknown; enum_code?: string | null }[] };
export type KommoLead = {
  id: number; name: string; price: number | null; status_id: number; pipeline_id: number; responsible_user_id: number | null;
  created_at: number; updated_at: number; closed_at: number | null; loss_reason_id?: number | null;
  custom_fields_values?: KommoField[] | null;
  _embedded?: { contacts?: { id: number; is_main?: boolean }[]; tags?: { id: number; name: string }[]; loss_reason?: { id: number; name: string }[] };
};
export type KommoContact = { id: number; name: string; first_name?: string; last_name?: string; created_at: number; custom_fields_values?: KommoField[] | null };
export type KommoStatus = { id: number; name: string; sort: number; type: number };

/** Токен дійсний, але інтеграції не дали цього доступу (наприклад, до історії чатів) */
export class KommoForbidden extends Error {
  constructor() { super("Kommo: в інтеграції немає цього доступу (403)"); }
}

/** Запису вже немає (чат або угоду видалили в Kommo) */
export class KommoMissing extends Error {}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PAUSE_MS = process.env.NODE_ENV === "test" ? 0 : 180;
let last = 0;

async function base() {
  const raw = (await getSecret("KOMMO_DOMAIN")) || "ivantour.kommo.com";
  const host = raw.replace(/^https?:\/\//, "").replace(/\/.*$/, "").trim();
  if (!/^[a-z0-9-]+\.(kommo|amocrm)\.(com|ru)$/i.test(host)) throw new Error("Адреса Kommo має бути на кшталт ivantour.kommo.com");
  return `https://${host}/api/v4`;
}

/** Обрив зʼєднання чи тимчасова помилка сервера Kommo - повторюємо одразу, а не чекаємо наступного кола */
async function request(url: string, token: string, attempt = 1): Promise<Response> {
  const wait = last + PAUSE_MS - Date.now();
  if (wait > 0) await sleep(wait);
  last = Date.now();
  let why: string;
  try {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}`, accept: "application/json" }, signal: AbortSignal.timeout(30_000) });
    if (res.status < 500 || attempt >= 4) return res;
    why = String(res.status);
  } catch (e) {
    const cause = (e as { cause?: { code?: string; message?: string } }).cause;
    why = cause?.code ?? cause?.message ?? (e as Error).message;
    if (attempt >= 4) throw new Error(`Kommo не відповідає: ${why}`);
  }
  await sleep(PAUSE_MS * 5 * attempt ** 2);
  return request(url, token, attempt + 1);
}

export async function kommoGet<T>(path: string): Promise<T | null> {
  const token = await getSecret("KOMMO_TOKEN");
  if (!token) throw new Error("Не задано токен Kommo (сторінка «Інтеграції»)");
  const res = await request(`${await base()}${path}`, token);
  if (res.status === 204) return null;
  if (res.status === 429) { await sleep(2000); return kommoGet<T>(path); }
  if (res.status === 401) throw new Error("Kommo не прийняв токен (401) - перевірте, що токен довгостроковий і не відкликаний");
  if (res.status === 403) throw new KommoForbidden();
  if (res.status === 404) throw new KommoMissing(`Kommo 404: ${(await res.text()).slice(0, 200)}`);
  if (!res.ok) throw new Error(`Kommo ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()) as T;
}

export async function kommoPipelineStatuses(pipelineId: number) {
  const r = await kommoGet<{ name: string; _embedded: { statuses: KommoStatus[] } }>(`/leads/pipelines/${pipelineId}`);
  return { name: r?.name ?? "", statuses: r?._embedded.statuses ?? [] };
}

export async function kommoLeadsPage(pipelineId: number, page: number, limit = 250) {
  const r = await kommoGet<{ _embedded: { leads: KommoLead[] }; _links?: { next?: unknown } }>(
    `/leads?filter[pipeline_id]=${pipelineId}&with=contacts,loss_reason&limit=${limit}&page=${page}&order[id]=asc`);
  return { leads: r?._embedded.leads ?? [], hasNext: !!r?._links?.next };
}

export async function kommoContacts(ids: number[]) {
  const out: KommoContact[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    const q = ids.slice(i, i + 50).map((id) => `filter[id][]=${id}`).join("&");
    const r = await kommoGet<{ _embedded: { contacts: KommoContact[] } }>(`/contacts?${q}&limit=50`);
    out.push(...(r?._embedded.contacts ?? []));
  }
  return out;
}

export async function kommoUsers() {
  const r = await kommoGet<{ _embedded: { users: { id: number; name: string }[] } }>(`/users?limit=250`);
  return r?._embedded.users ?? [];
}

export async function kommoPipelines() {
  const r = await kommoGet<{ _embedded: { pipelines: { id: number; name: string; _embedded?: { statuses?: KommoStatus[] } }[] } }>(`/leads/pipelines`);
  return (r?._embedded.pipelines ?? []).map((p) => ({ id: p.id, name: p.name, statuses: p._embedded?.statuses ?? [] }));
}

/** Угоди всіх воронок, змінені після вказаної секунди */
export async function kommoLeadsUpdated(from: number, page: number) {
  const r = await kommoGet<{ _embedded: { leads: KommoLead[] }; _links?: { next?: unknown } }>(
    `/leads?filter[updated_at][from]=${from}&with=contacts&limit=250&page=${page}&order[id]=asc`);
  return { leads: r?._embedded.leads ?? [], hasNext: !!r?._links?.next };
}

export async function kommoLeadsByIds(ids: number[]) {
  const q = ids.map((id) => `filter[id][]=${id}`).join("&");
  const r = await kommoGet<{ _embedded: { leads: KommoLead[] } }>(`/leads?${q}&with=contacts&limit=250`);
  return r?._embedded.leads ?? [];
}

export type KommoTalk = {
  talk_id: number; chat_id: string; contact_id: number | null; entity_id: number | null; entity_type: string | null;
  origin: string | null; source_id: number | null; created_at: number;
};
export async function kommoTalksByIds(ids: number[]) {
  const q = ids.map((id) => `filter[talk_id][]=${id}`).join("&");
  const r = await kommoGet<{ _embedded: { talks: KommoTalk[] } }>(`/talks?${q}&limit=250`);
  return r?._embedded.talks ?? [];
}

export type KommoChatEvent = { id: string; talkId: number; direction: "in" | "out"; at: Date; leadId: number | null; contactId: number | null; origin: string | null };
/** Час повідомлень у чатах за проміжок: у події є розмова, угода, напрямок і секунда, без тексту */
export async function kommoChatEvents(from: number, to: number, page: number): Promise<{ events: KommoChatEvent[]; hasNext: boolean }> {
  type Raw = { id: string; type: string; entity_id?: number; entity_type?: string; created_at: number; value_after?: unknown; _embedded?: { entity?: { linked_talk_contact_id?: number | null } } };
  const r = await kommoGet<{ _embedded: { events: Raw[] }; _links?: { next?: unknown } }>(
    `/events?filter[type]=incoming_chat_message,outgoing_chat_message&filter[created_at][from]=${from}&filter[created_at][to]=${to}&limit=250&page=${page}`);
  const raw = r?._embedded?.events ?? [];
  const events = raw.flatMap((e): KommoChatEvent[] => {
    const leadId = e.entity_type === "lead" ? e.entity_id ?? null : null;
    // Подія без номера розмови: рахуємо всі повідомлення угоди однією розмовою (відʼємний номер - наш, не Kommo)
    const talkId = Number(findKey(e.value_after, "talk_id")) || (leadId ? -leadId : 0);
    if (!talkId) return [];
    const origin = findKey(e.value_after, "origin");
    return [{
      id: String(e.id), talkId, direction: e.type === "incoming_chat_message" ? "in" : "out", at: new Date(e.created_at * 1000), leadId,
      contactId: e._embedded?.entity?.linked_talk_contact_id ?? (e.entity_type === "contact" ? e.entity_id ?? null : null), origin: typeof origin === "string" ? origin : null,
    }];
  });
  return { events, hasNext: raw.length > 0 && (!!r?._links?.next || raw.length >= 250) };
}

function findKey(v: unknown, key: string): unknown {
  if (Array.isArray(v)) { for (const x of v) { const r = findKey(x, key); if (r != null) return r; } return null; }
  if (v && typeof v === "object") {
    if (key in v) return (v as Record<string, unknown>)[key];
    for (const x of Object.values(v)) { const r = findKey(x, key); if (r != null) return r; }
  }
  return null;
}

export type KommoMessage = { id: string; type: "incoming" | "outgoing"; message_type: string; text: string | null; created_at: number; delivery_status?: string | null; attachment?: { type?: string | null } | null };
export async function kommoTalkMessages(talkId: number, page: number) {
  // Чат видалено в Kommo - текстів уже не буде, решта чатів від цього не чекає
  const r = await kommoGet<{ _embedded: { messages: KommoMessage[] }; _links?: { next?: unknown } }>(`/talks/${talkId}/messages?limit=250&page=${page}`)
    .catch((e) => { if (e instanceof KommoMissing) return null; throw e; });
  const messages = r?._embedded?.messages ?? [];
  return { messages, hasNext: messages.length > 0 && (!!r?._links?.next || messages.length >= 250) };
}

/** Телефони, email і ніки месенджерів з полів контакту */
export function contactFields(c: KommoContact) {
  const phones: string[] = [], emails: string[] = [];
  let telegram: string | null = null, instagram: string | null = null;
  for (const f of c.custom_fields_values ?? []) {
    const vals = f.values.map((v) => String(v.value ?? "").trim()).filter(Boolean);
    const name = `${f.field_code ?? ""} ${f.field_name ?? ""}`;
    if (f.field_code === "PHONE") phones.push(...vals);
    else if (f.field_code === "EMAIL") emails.push(...vals);
    else if (/telegram|телеграм/i.test(name)) telegram ??= vals[0] ?? null;
    else if (/instagram|інстаграм|инстаграм/i.test(name)) instagram ??= vals[0] ?? null;
  }
  return { phones, emails, telegram, instagram };
}
