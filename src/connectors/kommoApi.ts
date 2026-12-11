/**
 * Kommo REST API v4 (developers.kommo.com): лише читання - угоди «Головної воронки», контакти, користувачі.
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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let last = 0;

async function base() {
  const raw = (await getSecret("KOMMO_DOMAIN")) || "ivantour.kommo.com";
  const host = raw.replace(/^https?:\/\//, "").replace(/\/.*$/, "").trim();
  if (!/^[a-z0-9-]+\.(kommo|amocrm)\.(com|ru)$/i.test(host)) throw new Error("Адреса Kommo має бути на кшталт ivantour.kommo.com");
  return `https://${host}/api/v4`;
}

export async function kommoGet<T>(path: string): Promise<T | null> {
  const token = await getSecret("KOMMO_TOKEN");
  if (!token) throw new Error("Не задано токен Kommo (сторінка «Інтеграції»)");
  const wait = last + 180 - Date.now();
  if (wait > 0) await sleep(wait);
  last = Date.now();
  const res = await fetch(`${await base()}${path}`, { headers: { Authorization: `Bearer ${token}`, accept: "application/json" } });
  if (res.status === 204) return null;
  if (res.status === 429) { await sleep(2000); return kommoGet<T>(path); }
  if (res.status === 401) throw new Error("Kommo не прийняв токен (401) - перевірте, що токен довгостроковий і не відкликаний");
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
