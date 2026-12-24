/**
 * Ретро-дані з Kommo (записи 69, 70, 76): лише «Головна воронка».
 * Кожна угода Kommo → угода у воронці «Продажі» з датою створення з Kommo; контакт → клієнт CRM.
 * Клієнта шукаємо за id контакту Kommo, телефоном, ніком Telegram, ніком Instagram - так переписки з Zernio/Unipile
 * склеюються з історією Kommo. Відкриті угоди без руху понад 90 днів вважаємо закритими («Kommo: давно без руху»).
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import { db, schema, type Executor } from "../db/client";
import { contactFields, kommoContacts, kommoLeadsPage, kommoPipelineStatuses, kommoUsers, type KommoContact, type KommoLead, type KommoStatus } from "../connectors/kommoApi";
import { normalizeEmail, normalizePhone, normalizeUsername } from "../lib/contacts";
import { SYSTEM } from "./audit";
import { clientByUsername } from "./bookings";
import { addContact, createClient, resolveClientId, suggestDuplicate } from "./clients";
import { givenNameOnly } from "./namesakes";
import { createDeal } from "./deals";
import { pipelineId, PIPELINES, STAGE, stageId } from "./refs";

export const KOMMO_MAIN_PIPELINE = 13197775;
const STALE_DAYS = 90;

type Mapped = { status: "open" | "won" | "lost"; stage: string; qualified: boolean };

/** Етап Kommo → етап «Продажів» за назвою (назви етапів у Kommo можуть мінятися) */
export function mapStatus(s: KommoStatus | undefined, id: number): Mapped {
  if (id === 142) return { status: "won", stage: STAGE.won, qualified: true };
  if (id === 143) return { status: "lost", stage: STAGE.lost, qualified: false };
  const n = (s?.name ?? "").toLowerCase();
  if (/видален|удален|спам/.test(n)) return { status: "lost", stage: STAGE.lost, qualified: false };
  if (/аванс|супровод|оплат|тур заверш|відгук|отзыв|база клієнт/.test(n)) return { status: "won", stage: STAGE.won, qualified: true };
  if (/договор|підписан|думає|думает|переписк|консульт/.test(n)) return { status: "open", stage: STAGE.conversation, qualified: true };
  if (/кваліф|квалиф/.test(n)) return { status: "open", stage: STAGE.qualification, qualified: true };
  if (/в робот|в работ/.test(n)) return { status: "open", stage: STAGE.inWork, qualified: false };
  return { status: "open", stage: STAGE.newInquiry, qualified: false };
}

export async function startKommoImport(userId: string | null) {
  const running = await db.select().from(schema.kommoJobs).where(sql`${schema.kommoJobs.status} in ('queued','running')`).limit(1);
  if (running[0]) return running[0];
  const [j] = await db.insert(schema.kommoJobs).values({ pipelineId: KOMMO_MAIN_PIPELINE, startedByUserId: userId }).returning();
  return j!;
}

export async function kommoStatus() {
  const [j] = await db.select().from(schema.kommoJobs).orderBy(sql`${schema.kommoJobs.createdAt} desc`).limit(1);
  return j ?? null;
}

let statusCache: { at: number; byId: Map<number, KommoStatus>; users: Map<number, string> } | null = null;

/** Одна сторінка (до 250 угод) за виклик - worker викликає, поки задача не завершиться */
export async function runKommoImport(): Promise<number> {
  const [job] = await db.select().from(schema.kommoJobs).where(sql`${schema.kommoJobs.status} in ('queued','running')`).orderBy(schema.kommoJobs.createdAt).limit(1);
  if (!job) return 0;
  try {
    if (!statusCache || Date.now() - statusCache.at > 10 * 60_000) {
      const p = await kommoPipelineStatuses(job.pipelineId);
      const users = await kommoUsers();
      statusCache = { at: Date.now(), byId: new Map(p.statuses.map((s) => [s.id, s])), users: new Map(users.map((u) => [u.id, u.name])) };
    }
    const { leads, hasNext } = await kommoLeadsPage(job.pipelineId, job.page);
    const ids = [...new Set(leads.flatMap((l) => (l._embedded?.contacts ?? []).map((c) => c.id)))];
    const contacts = new Map((ids.length ? await kommoContacts(ids) : []).map((c) => [c.id, c]));
    const stats = { leads: 0, created: 0, linked: 0, deals: 0 };
    for (const lead of leads) {
      await db.transaction(async (tx) => {
        const r = await importLead(tx, lead, contacts, statusCache!);
        stats.leads++; stats.deals += r.deal ? 1 : 0;
        if (r.client === "created") stats.created++; else if (r.client === "linked") stats.linked++;
      });
    }
    const done = !hasNext || leads.length === 0;
    await db.update(schema.kommoJobs).set({
      status: done ? "done" : "running", page: job.page + 1, total: job.total + leads.length,
      leads: job.leads + stats.leads, contacts: job.contacts + contacts.size, clientsCreated: job.clientsCreated + stats.created,
      clientsLinked: job.clientsLinked + stats.linked, deals: job.deals + stats.deals, ...(done ? { finishedAt: new Date() } : {}),
    }).where(eq(schema.kommoJobs.id, job.id));
    return leads.length;
  } catch (e) {
    await db.update(schema.kommoJobs).set({ status: "failed", error: (e as Error).message.slice(0, 500), finishedAt: new Date() }).where(eq(schema.kommoJobs.id, job.id));
    return 0;
  }
}

/** Картка CRM для контакту Kommo: уже звʼязана, за телефоном або за ніком */
export async function findKommoClient(ex: Executor, contactId: number | null, f: { phones: string[]; telegram: string | null; instagram: string | null }) {
  if (contactId) {
    const known = await ex.query.kommoContactsTable.findFirst({ where: eq(schema.kommoContactsTable.contactId, contactId) });
    if (known?.clientId) {
      const id = await resolveClientId(ex, known.clientId);
      const c = await ex.query.clients.findFirst({ where: eq(schema.clients.id, id), columns: { deletedAt: true } });
      if (c && !c.deletedAt) return id;
    }
    const r = await ex.select({ id: schema.clients.id }).from(schema.clients)
      .where(and(sql`${schema.clients.customFields}->>'kommoContactId' = ${String(contactId)}`, isNull(schema.clients.deletedAt), isNull(schema.clients.mergedIntoId))).limit(1);
    if (r[0]) return r[0].id;
  }
  for (const raw of f.phones) {
    const phone = normalizePhone(raw);
    if (!phone) continue;
    const r = await ex.select({ id: schema.clientContacts.clientId }).from(schema.clientContacts)
      .innerJoin(schema.clients, eq(schema.clients.id, schema.clientContacts.clientId))
      .where(and(eq(schema.clientContacts.kind, "phone"), eq(schema.clientContacts.value, phone), isNull(schema.clients.deletedAt), isNull(schema.clients.mergedIntoId))).limit(1);
    if (r[0]) return r[0].id;
  }
  const tg = nick(f.telegram), ig = nick(f.instagram);
  return (await clientByUsername(ex, "telegram", tg)) ?? (await clientByUsername(ex, "instagram", ig));
}

const nick = (v: string | null) => {
  if (!v) return null;
  const url = v.match(/(?:instagram\.com|t\.me)\/([A-Za-z0-9._]+)/i);
  if (url) return url[1]!.toLowerCase();
  if (/\s/.test(v) || /^\+?[\d\s()-]{9,}$/.test(v)) return null;
  return normalizeUsername(v);
};

async function importLead(ex: Executor, lead: KommoLead, contacts: Map<number, KommoContact>, refs: NonNullable<typeof statusCache>) {
  const link = lead._embedded?.contacts ?? [];
  const kc = contacts.get((link.find((c) => c.is_main) ?? link[0])?.id ?? -1);
  const f = kc ? contactFields(kc) : { phones: [], emails: [], telegram: null, instagram: null };
  const created = new Date(lead.created_at * 1000);
  let clientId = await findKommoClient(ex, kc?.id ?? null, f);
  let client: "created" | "linked" | "kept" = "kept";
  if (!clientId) {
    const name = kc?.name?.trim() || lead.name?.trim() || "Клієнт з Kommo";
    const c = await createClient(ex, SYSTEM, { displayName: name, phone: f.phones[0] ?? null, email: f.emails[0] ?? null, origin: "import", firstTouchAt: created });
    clientId = c.id; client = "created";
  } else client = "linked";
  for (const p of f.phones) { const v = normalizePhone(p); if (v) await addContact(ex, clientId, "phone", v, "import"); }
  for (const e of f.emails) { const v = normalizeEmail(e); if (v) await addContact(ex, clientId, "email", v, "import"); }
  const cur = await ex.query.clients.findFirst({ where: eq(schema.clients.id, clientId) });
  const cf = { ...((cur?.customFields as Record<string, unknown>) ?? {}) };
  if (kc && !cf.kommoContactId) cf.kommoContactId = String(kc.id);
  const tg = nick(f.telegram), ig = nick(f.instagram);
  if (tg && !cf.telegram) cf.telegram = `@${tg}`;
  if (ig && !cf.instagram) cf.instagram = `@${ig}`;
  const placeholder = !cur?.displayName || cur.displayName.startsWith("@") || cur.displayName === "Новий клієнт" || /^\+?\d[\d\s]+$/.test(cur.displayName);
  await ex.update(schema.clients).set({
    customFields: cf,
    ...(placeholder && kc?.name?.trim() ? { displayName: kc.name.trim() } : {}),
    firstTouchAt: sql`least(coalesce(${schema.clients.firstTouchAt}, ${created.toISOString()}::timestamptz), ${created.toISOString()}::timestamptz)`,
  }).where(eq(schema.clients.id, clientId));

  // Угода
  const st = refs.byId.get(lead.status_id);
  let m = mapStatus(st, lead.status_id);
  const updated = new Date(lead.updated_at * 1000);
  const stale = m.status === "open" && Date.now() - updated.getTime() > STALE_DAYS * 86400_000;
  if (stale) m = { ...m, status: "lost", stage: STAGE.lost };
  const kommo = {
    leadId: lead.id, status: st?.name ?? String(lead.status_id), qualified: m.qualified, price: lead.price ?? null,
    responsible: lead.responsible_user_id ? refs.users.get(lead.responsible_user_id) ?? null : null,
    tags: (lead._embedded?.tags ?? []).map((t) => t.name), createdAt: created.toISOString(), updatedAt: updated.toISOString(),
    lossReason: lead._embedded?.loss_reason?.[0]?.name ?? null,
  };
  const existing = await ex.select().from(schema.deals).where(and(sql`${schema.deals.customFields}->'kommo'->>'leadId' = ${String(lead.id)}`, isNull(schema.deals.deletedAt))).limit(1);
  const closedAt = lead.closed_at ? new Date(lead.closed_at * 1000) : stale ? updated : null;
  const lostReason = m.status === "lost" ? (stale ? "Kommo: давно без руху" : kommo.lossReason ? kommo.lossReason : "Kommo: закрито") : null;
  if (existing[0]) {
    await ex.update(schema.deals).set({ customFields: { ...(existing[0].customFields as object), kommo } }).where(eq(schema.deals.id, existing[0].id));
    return { client, deal: false };
  }
  const pid = await pipelineId(ex, PIPELINES.main);
  if (m.status === "open") {
    const open = await ex.select().from(schema.deals).where(and(eq(schema.deals.clientId, clientId), eq(schema.deals.pipelineId, pid), eq(schema.deals.status, "open"), isNull(schema.deals.deletedAt))).limit(1);
    if (open[0]) {
      // У клієнта вже є відкрита угода з переписки - доповнюємо її даними Kommo, другу не створюємо
      await ex.update(schema.deals).set({ customFields: { ...(open[0].customFields as object), kommo },
        createdAt: sql`least(${schema.deals.createdAt}, ${created.toISOString()}::timestamptz)` }).where(eq(schema.deals.id, open[0].id));
      return { client, deal: false };
    }
    const { deal } = await createDeal(ex, SYSTEM, { clientId, pipelineCode: PIPELINES.main, stageCode: m.stage, title: lead.name || undefined, at: created });
    await ex.update(schema.deals).set({ customFields: { ...(deal.customFields as object), kommo }, lastActivityAt: updated }).where(eq(schema.deals.id, deal.id));
    return { client, deal: true };
  }
  // Це звернення вже є угодою CRM з переписки - закрита копія з Kommo поруч не потрібна (запис 141)
  if (m.status === "lost") {
    const [same] = await ex.select().from(schema.deals).where(and(eq(schema.deals.clientId, clientId), eq(schema.deals.pipelineId, pid), isNull(schema.deals.deletedAt),
      sql`not ${schema.deals.customFields} ? 'kommo' and ${schema.deals.createdAt} between ${created.toISOString()}::timestamptz - interval '1 day' and ${created.toISOString()}::timestamptz + interval '1 day'`)).limit(1);
    if (same) {
      await ex.update(schema.deals).set({ customFields: { ...(same.customFields as object), kommo } }).where(eq(schema.deals.id, same.id));
      return { client, deal: false };
    }
  }
  await ex.insert(schema.deals).values({
    clientId, pipelineId: pid, stageId: await stageId(ex, PIPELINES.main, m.stage), title: lead.name || `${cur?.displayName ?? "Клієнт"} · Kommo`,
    status: m.status, closedAt, lostReason, customFields: { kommo }, createdAt: created, lastActivityAt: updated, stageChangedAt: closedAt ?? updated,
  });
  return { client, deal: true };
}

/**
 * Запис 95: клієнт з Kommo без жодної переписки в CRM, а поруч - картка з перепискою в Instagram/Telegram з тим самим імʼям.
 * Kommo не дає ніків Instagram для таких контактів, тому склеїти автоматично за сильним ключем не можна - пропонуємо
 * менеджеру обʼєднати («Схоже, це та сама людина»). Кожного клієнта перевіряємо один раз (customFields.kommoNameChecked).
 */
export async function runKommoNameMatch(limit = 300) {
  const norm = (col: string) => sql.raw(`lower(regexp_replace(btrim(${col}), '\\s+', ' ', 'g'))`);
  const batch = await db.execute(sql`select k.id from clients k
    where k.custom_fields ? 'kommoContactId' and coalesce(k.custom_fields->>'kommoNameChecked', '') = ''
      and k.deleted_at is null and k.merged_into_id is null
      and not exists (select 1 from conversations c where c.client_id = k.id)
    limit ${limit}`) as unknown as { id: string }[];
  if (!batch.length) return 0;
  const ids = batch.map((b) => b.id);
  const pairs = await db.execute(sql`select k.id as kid, k.display_name as name, array_agg(o.id::text) as others from clients k
    join clients o on o.id <> k.id and ${norm("o.display_name")} = ${norm("k.display_name")}
      and o.deleted_at is null and o.merged_into_id is null
      and exists (select 1 from conversations c where c.client_id = o.id and c.kind = 'direct')
    where k.id in (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)}) and length(btrim(k.display_name)) >= 4
      and k.display_name not in ('Клієнт з Kommo', 'Новий клієнт')
    group by k.id`) as unknown as { kid: string; name: string; others: string[] }[];
  let n = 0;
  for (const p of pairs) {
    // Саме лише імʼя без прізвища чи однакове імʼя в кількох людей - не пропонуємо навмання (запис 144)
    if (p.others.length !== 1 || givenNameOnly(p.name)) continue;
    await suggestDuplicate(db, p.kid, p.others[0]!, "Те саме імʼя: угода з Kommo без переписки і переписка в месенджері");
    n++;
  }
  await db.execute(sql`update clients set custom_fields = coalesce(custom_fields, '{}'::jsonb) || '{"kommoNameChecked":"1"}'::jsonb
    where id in (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)})`);
  return n;
}
