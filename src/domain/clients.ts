/**
 * Клієнти: створення, контакти, склейка (обʼєднання) і її скасування, підказки дублів,
 * редагування з перевіркою конфлікту (двоє менеджерів правлять одне поле одночасно).
 */
import { and, desc, eq, ilike, inArray, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { schema, type Executor } from "../db/client";
import { AppError, ConflictError, notFound } from "../lib/errors";
import { normalizeEmail, normalizePhone } from "../lib/contacts";
import { audit, recordFieldChanges, type Actor } from "./audit";
import { unfoldChats } from "./unfold";

type ContactKind = "phone" | "email";
type ContactOrigin = "profile" | "text" | "manual" | "import";

/** Якщо картку обʼєднано - повертає головну */
export async function resolveClientId(ex: Executor, clientId: string): Promise<string> {
  let id = clientId;
  for (let i = 0; i < 10; i++) {
    const c = await ex.query.clients.findFirst({ where: eq(schema.clients.id, id), columns: { mergedIntoId: true } });
    if (!c?.mergedIntoId) return id;
    id = c.mergedIntoId;
  }
  return id;
}

export async function createClient(ex: Executor, actor: Actor, input: {
  displayName: string; firstName?: string | null; lastName?: string | null;
  phone?: string | null; email?: string | null; responsibleUserId?: string | null;
  origin?: ContactOrigin; firstTouchAt?: Date;
}) {
  const phone = normalizePhone(input.phone);
  const email = normalizeEmail(input.email);
  const [c] = await ex.insert(schema.clients).values({
    displayName: input.displayName.trim() || "Без імені",
    firstName: input.firstName ?? null, lastName: input.lastName ?? null,
    primaryPhone: phone, primaryEmail: email,
    responsibleUserId: input.responsibleUserId ?? null,
    firstTouchAt: input.firstTouchAt ?? new Date(), lastActivityAt: input.firstTouchAt ?? new Date(),
  }).returning();
  const origin = input.origin ?? "manual";
  if (phone) await addContact(ex, c!.id, "phone", phone, origin);
  if (email) await addContact(ex, c!.id, "email", email, origin);
  await audit(ex, actor, "client.create", "client", c!.id);
  return c!;
}

export async function addContact(ex: Executor, clientId: string, kind: ContactKind, value: string, origin: ContactOrigin) {
  await ex.insert(schema.clientContacts).values({ clientId, kind, value, origin }).onConflictDoNothing();
  if (origin !== "text") {
    const col = kind === "phone" ? schema.clients.primaryPhone : schema.clients.primaryEmail;
    await ex.update(schema.clients).set(kind === "phone" ? { primaryPhone: value } : { primaryEmail: value })
      .where(and(eq(schema.clients.id, clientId), isNull(col)));
  }
}

/** Знаходить живого клієнта за нормалізованим контактом. strongOnly - лише контакти з профілю/вручну/імпорту. */
export async function findClientsByContact(ex: Executor, kind: ContactKind, value: string, strongOnly = false) {
  const rows = await ex.select({ clientId: schema.clientContacts.clientId, origin: schema.clientContacts.origin })
    .from(schema.clientContacts)
    .innerJoin(schema.clients, eq(schema.clients.id, schema.clientContacts.clientId))
    .where(and(
      eq(schema.clientContacts.kind, kind), eq(schema.clientContacts.value, value),
      isNull(schema.clients.deletedAt),
      strongOnly ? ne(schema.clientContacts.origin, "text") : undefined,
    ));
  return rows;
}

/** Причина найслабшої підказки: у профілі лише прізвище */
export const SURNAME_ONLY = "Однакове прізвище";
/** Чиї це можуть бути чати для броні без переписки (bookingMatch.ts). Одному бронюванню тут часто відповідають кілька карток, тому разом усі не обʼєднуються */
export const CHAT_HINTS = { phone: "Телефон з бронювання є в цій переписці", text: "У переписці є це імʼя і прізвище", name: "Однакові імʼя і прізвище", surname: SURNAME_ONLY } as const;
const noChatHint = (reason: string) => (Object.values(CHAT_HINTS) as string[]).includes(reason);

export async function suggestDuplicate(ex: Executor, a: string, b: string, reason: string) {
  if (a === b) return;
  const [x, y] = a < b ? [a, b] : [b, a];
  await ex.insert(schema.duplicateSuggestions).values({ clientA: x, clientB: y, reason })
    .onConflictDoUpdate({ target: [schema.duplicateSuggestions.clientA, schema.duplicateSuggestions.clientB], set: { status: "open", reason }, setWhere: eq(schema.duplicateSuggestions.status, "stale") });
}

/**
 * Обʼєднує merged у primary. Переносить канали, контакти, діалоги, повідомлення, угоди, дотики, задачі, мітки.
 * Якщо в обох є відкрита угода в одній воронці - лишається старша, молодша приховується (повертається при скасуванні).
 */
export async function mergeClients(ex: Executor, actor: Actor, primaryId: string, mergedId: string, reason: string) {
  if (primaryId === mergedId) throw new AppError("merge_self", "Не можна обʼєднати клієнта з самим собою");
  const [p, m] = await Promise.all([
    ex.query.clients.findFirst({ where: eq(schema.clients.id, primaryId) }),
    ex.query.clients.findFirst({ where: eq(schema.clients.id, mergedId) }),
  ]);
  if (!p || p.deletedAt) throw notFound("Клієнта");
  if (!m || m.deletedAt) throw notFound("Клієнта для обʼєднання");

  const ids = async <T extends { id: string }>(q: Promise<T[]>) => (await q).map((r) => r.id);
  const identities = await ids(ex.select({ id: schema.channelIdentities.id }).from(schema.channelIdentities).where(eq(schema.channelIdentities.clientId, mergedId)));
  const conversations = await ids(ex.select({ id: schema.conversations.id }).from(schema.conversations).where(eq(schema.conversations.clientId, mergedId)));
  const touchpoints = await ids(ex.select({ id: schema.touchpoints.id }).from(schema.touchpoints).where(eq(schema.touchpoints.clientId, mergedId)));
  const tasks = await ids(ex.select({ id: schema.tasks.id }).from(schema.tasks).where(eq(schema.tasks.clientId, mergedId)));
  const attachments = await ids(ex.select({ id: schema.attachments.id }).from(schema.attachments).where(eq(schema.attachments.clientId, mergedId)));
  const notes = await ids(ex.select({ id: schema.notes.id }).from(schema.notes).where(eq(schema.notes.clientId, mergedId)));
  const bookings = await ids(ex.select({ id: schema.bookings.id }).from(schema.bookings).where(eq(schema.bookings.clientId, mergedId)));
  const reviews = await ids(ex.select({ id: schema.clientReviews.id }).from(schema.clientReviews).where(eq(schema.clientReviews.clientId, mergedId)));
  const documents = await ids(ex.select({ id: schema.clientDocuments.id }).from(schema.clientDocuments).where(eq(schema.clientDocuments.clientId, mergedId)));

  const kommoContacts = (await ex.update(schema.kommoContactsTable).set({ clientId: primaryId }).where(eq(schema.kommoContactsTable.clientId, mergedId)).returning({ id: schema.kommoContactsTable.contactId })).map((r) => r.id);

  // Контакти: переносимо ті, яких немає в головній картці
  const pContacts = await ex.select().from(schema.clientContacts).where(eq(schema.clientContacts.clientId, primaryId));
  const mContacts = await ex.select().from(schema.clientContacts).where(eq(schema.clientContacts.clientId, mergedId));
  const movedContacts = mContacts.filter((mc) => !pContacts.some((pc) => pc.kind === mc.kind && pc.value === mc.value)).map((c) => c.id);

  // Угоди
  const mDeals = await ex.select().from(schema.deals).where(and(eq(schema.deals.clientId, mergedId), isNull(schema.deals.deletedAt)));
  const pOpen = await ex.select().from(schema.deals).where(and(eq(schema.deals.clientId, primaryId), eq(schema.deals.status, "open"), isNull(schema.deals.deletedAt)));
  const hiddenDeals: string[] = [];
  const relinkedTouchpoints: { id: string; dealId: string }[] = [];
  const movedDeals: string[] = [];
  for (const d of mDeals) {
    const clash = d.status === "open" ? pOpen.find((o) => o.pipelineId === d.pipelineId) : undefined;
    if (!clash) { movedDeals.push(d.id); continue; }
    // Лишаємо старшу угоду відкритою
    const [keep, hide] = clash.createdAt <= d.createdAt ? [clash, d] : [d, clash];
    hiddenDeals.push(hide.id);
    if (keep.id === d.id) movedDeals.push(d.id);
    await ex.update(schema.deals).set({
      deletedAt: new Date(),
      customFields: sql`${schema.deals.customFields} || ${JSON.stringify({ mergedIntoDealId: keep.id })}::jsonb`,
    }).where(eq(schema.deals.id, hide.id));
    const rel = await ex.update(schema.touchpoints).set({ dealId: keep.id }).where(eq(schema.touchpoints.dealId, hide.id)).returning({ id: schema.touchpoints.id });
    relinkedTouchpoints.push(...rel.map((r) => ({ id: r.id, dealId: hide.id })));
    await ex.update(schema.deals).set({ unreadCount: sql`${schema.deals.unreadCount} + ${hide.unreadCount}`, lastActivityAt: hide.lastActivityAt > keep.lastActivityAt ? hide.lastActivityAt : keep.lastActivityAt }).where(eq(schema.deals.id, keep.id));
  }
  // угоди, приховані з боку головного клієнта, не переносяться, тому з movedDeals виключаємо лише приховані merged
  const movedDealsFinal = movedDeals.filter((id) => !hiddenDeals.includes(id));

  const mTags = await ex.select().from(schema.clientTags).where(eq(schema.clientTags.clientId, mergedId));
  const pTags = await ex.select().from(schema.clientTags).where(eq(schema.clientTags.clientId, primaryId));
  const addedTags = mTags.filter((t) => !pTags.some((x) => x.tagId === t.tagId)).map((t) => t.tagId);

  if (identities.length) await ex.update(schema.channelIdentities).set({ clientId: primaryId }).where(inArray(schema.channelIdentities.id, identities));
  if (conversations.length) await ex.update(schema.conversations).set({ clientId: primaryId }).where(inArray(schema.conversations.id, conversations));
  await ex.update(schema.messages).set({ clientId: primaryId }).where(eq(schema.messages.clientId, mergedId));
  if (touchpoints.length) await ex.update(schema.touchpoints).set({ clientId: primaryId }).where(inArray(schema.touchpoints.id, touchpoints));
  if (tasks.length) await ex.update(schema.tasks).set({ clientId: primaryId }).where(inArray(schema.tasks.id, tasks));
  if (attachments.length) await ex.update(schema.attachments).set({ clientId: primaryId }).where(inArray(schema.attachments.id, attachments));
  if (notes.length) await ex.update(schema.notes).set({ clientId: primaryId }).where(inArray(schema.notes.id, notes));
  if (reviews.length) await ex.update(schema.clientReviews).set({ clientId: primaryId }).where(inArray(schema.clientReviews.id, reviews));
  if (documents.length) await ex.update(schema.clientDocuments).set({ clientId: primaryId }).where(inArray(schema.clientDocuments.id, documents));
  if (bookings.length) await ex.update(schema.bookings).set({ clientId: primaryId }).where(inArray(schema.bookings.id, bookings));
  if (movedContacts.length) await ex.update(schema.clientContacts).set({ clientId: primaryId }).where(inArray(schema.clientContacts.id, movedContacts));
  if (movedDealsFinal.length) await ex.update(schema.deals).set({ clientId: primaryId }).where(inArray(schema.deals.id, movedDealsFinal));
  if (addedTags.length) await ex.insert(schema.clientTags).values(addedTags.map((tagId) => ({ clientId: primaryId, tagId }))).onConflictDoNothing();

  // Зірочки менеджерів: на приховану картку повертатись нікуди, тому вони переходять на головну
  const addedStars = (await ex.execute(sql`insert into client_stars (user_id, client_id, created_at) select user_id, ${primaryId}::uuid, created_at from client_stars where client_id = ${mergedId}
    on conflict do nothing returning user_id`) as unknown as { user_id: string }[]).map((r) => r.user_id);

  // Порожні поля головної картки заповнюємо з обʼєднаної
  const fill: Record<string, unknown> = {};
  for (const k of ["firstName", "lastName", "birthDate", "primaryPhone", "primaryEmail", "responsibleUserId"] as const) {
    if (p[k] == null && m[k] != null) fill[k] = m[k];
  }
  // Ніки месенджерів, код клієнта з таблиці, id контакту Kommo - доповнюємо, не перезаписуючи
  const pcf = (p.customFields ?? {}) as Record<string, unknown>, mcf = (m.customFields ?? {}) as Record<string, unknown>;
  const cfAdd = Object.fromEntries(["telegram", "instagram", "sheetClientId", "kommoContactId", "passportEnc"].filter((k) => pcf[k] == null && mcf[k] != null).map((k) => [k, mcf[k]]));
  if (Object.keys(cfAdd).length) { fill.customFields = { ...pcf, ...cfAdd }; }
  if (p.passportValidUntil == null && m.passportValidUntil != null) fill.passportValidUntil = m.passportValidUntil;
  // Аванс внесла та сама людина: без цього вона зникла б зі списку «Внесли аванс» (запис 151)
  if (m.customerSince && (!p.customerSince || m.customerSince < p.customerSince)) fill.customerSince = m.customerSince;
  if (m.firstTouchAt && (!p.firstTouchAt || m.firstTouchAt < p.firstTouchAt)) fill.firstTouchAt = m.firstTouchAt;
  if (m.lastActivityAt && (!p.lastActivityAt || m.lastActivityAt > p.lastActivityAt)) fill.lastActivityAt = m.lastActivityAt;
  if (Object.keys(fill).length) await ex.update(schema.clients).set({ ...fill, updatedAt: new Date() }).where(eq(schema.clients.id, primaryId));
  await ex.update(schema.clients).set({ mergedIntoId: primaryId, deletedAt: new Date() }).where(eq(schema.clients.id, mergedId));
  await ex.update(schema.duplicateSuggestions).set({ status: "merged" })
    .where(or(and(eq(schema.duplicateSuggestions.clientA, primaryId), eq(schema.duplicateSuggestions.clientB, mergedId)),
      and(eq(schema.duplicateSuggestions.clientA, mergedId), eq(schema.duplicateSuggestions.clientB, primaryId))));

  const snapshot = { identities, conversations, touchpoints, tasks, attachments, notes, bookings, reviews, documents, kommoContacts, movedContacts, movedDeals: movedDealsFinal, hiddenDeals, relinkedTouchpoints, addedTags, addedStars, filled: Object.keys(fill), before: p };
  const [rec] = await ex.insert(schema.clientMerges).values({ primaryClientId: primaryId, mergedClientId: mergedId, reason, byUserId: actor.userId, snapshot }).returning();
  await rereadChats(ex, [primaryId]);
  await audit(ex, actor, "client.merge", "client", primaryId, { mergedId, reason, mergeId: rec!.id });
  return rec!;
}

/** Переписка картки змінилась (обʼєднали або розділили) - обробник заново розбере її угоди (signals.ts) */
async function rereadChats(ex: Executor, clientIds: string[]) {
  await ex.update(schema.deals).set({ signalsAt: null }).where(and(inArray(schema.deals.clientId, clientIds), eq(schema.deals.status, "open")));
}

type MergeSnapshot = {
  identities: string[]; conversations: string[]; touchpoints: string[]; tasks: string[]; attachments: string[]; notes?: string[]; bookings?: string[]; reviews?: string[]; documents?: string[]; kommoContacts?: number[];
  movedContacts: string[]; movedDeals: string[]; hiddenDeals: string[]; relinkedTouchpoints: { id: string; dealId: string }[]; addedTags: string[]; addedStars?: string[]; filled: string[];
  before: Record<string, unknown>;
};

/** Скасування склейки: усе, що перенесли, повертається на другу картку */
export async function undoMerge(ex: Executor, actor: Actor, mergeId: string) {
  const rec = await ex.query.clientMerges.findFirst({ where: eq(schema.clientMerges.id, mergeId) });
  if (!rec) throw notFound("Обʼєднання");
  if (rec.undoneAt) throw new AppError("already_undone", "Це обʼєднання вже скасовано");
  const s = rec.snapshot as MergeSnapshot;
  const back = rec.mergedClientId;
  if (s.identities.length) await ex.update(schema.channelIdentities).set({ clientId: back }).where(inArray(schema.channelIdentities.id, s.identities));
  if (s.conversations.length) {
    await ex.update(schema.conversations).set({ clientId: back }).where(inArray(schema.conversations.id, s.conversations));
    await ex.update(schema.messages).set({ clientId: back }).where(inArray(schema.messages.conversationId, s.conversations));
  }
  if (s.touchpoints.length) await ex.update(schema.touchpoints).set({ clientId: back }).where(inArray(schema.touchpoints.id, s.touchpoints));
  if (s.tasks.length) await ex.update(schema.tasks).set({ clientId: back }).where(inArray(schema.tasks.id, s.tasks));
  if (s.attachments.length) await ex.update(schema.attachments).set({ clientId: back }).where(inArray(schema.attachments.id, s.attachments));
  if (s.notes?.length) await ex.update(schema.notes).set({ clientId: back }).where(inArray(schema.notes.id, s.notes));
  if (s.reviews?.length) await ex.update(schema.clientReviews).set({ clientId: back }).where(inArray(schema.clientReviews.id, s.reviews));
  if (s.documents?.length) await ex.update(schema.clientDocuments).set({ clientId: back }).where(inArray(schema.clientDocuments.id, s.documents));
  if (s.kommoContacts?.length) await ex.update(schema.kommoContactsTable).set({ clientId: back }).where(inArray(schema.kommoContactsTable.contactId, s.kommoContacts));
  if (s.bookings?.length) await ex.update(schema.bookings).set({ clientId: back }).where(inArray(schema.bookings.id, s.bookings));
  if (s.movedContacts.length) await ex.update(schema.clientContacts).set({ clientId: back }).where(inArray(schema.clientContacts.id, s.movedContacts));
  if (s.movedDeals.length) await ex.update(schema.deals).set({ clientId: back }).where(inArray(schema.deals.id, s.movedDeals));
  if (s.hiddenDeals.length) await ex.update(schema.deals).set({ deletedAt: null }).where(inArray(schema.deals.id, s.hiddenDeals));
  for (const t of s.relinkedTouchpoints ?? []) await ex.update(schema.touchpoints).set({ dealId: t.dealId }).where(eq(schema.touchpoints.id, t.id));
  if (s.addedTags.length) await ex.delete(schema.clientTags).where(and(eq(schema.clientTags.clientId, rec.primaryClientId), inArray(schema.clientTags.tagId, s.addedTags)));
  if (s.addedStars?.length) await ex.delete(schema.clientStars).where(and(eq(schema.clientStars.clientId, rec.primaryClientId), inArray(schema.clientStars.userId, s.addedStars)));
  if (s.filled.length) {
    const restore: Record<string, unknown> = {};
    for (const k of s.filled) {
      const v = s.before[k];
      restore[k] = ["firstTouchAt", "lastActivityAt", "customerSince"].includes(k) && typeof v === "string" ? new Date(v) : v ?? null;
    }
    await ex.update(schema.clients).set(restore).where(eq(schema.clients.id, rec.primaryClientId));
  }
  await ex.update(schema.clients).set({ mergedIntoId: null, deletedAt: null }).where(eq(schema.clients.id, back));
  await ex.update(schema.clientMerges).set({ undoneAt: new Date() }).where(eq(schema.clientMerges.id, mergeId));
  // Розмови, які злились, поки картка була спільною, теж повертаються
  await unfoldChats(ex, [await resolveClientId(ex, rec.primaryClientId), back]);
  await rereadChats(ex, [rec.primaryClientId, back]);
  await audit(ex, actor, "client.merge_undo", "client", rec.primaryClientId, { mergeId, restoredClientId: back });
}

const EDITABLE = ["displayName", "firstName", "lastName", "birthDate", "notes", "responsibleUserId", "customFields", "country"] as const;
type ClientPatch = Partial<Record<(typeof EDITABLE)[number], unknown>>;

/**
 * Редагування картки. expected - значення полів, які бачив менеджер до правки.
 * Якщо хтось інший встиг змінити те саме поле - 409 з поточними значеннями, нічого не зберігається.
 */
export async function updateClient(ex: Executor, actor: Actor, clientId: string, patch: ClientPatch, expected?: ClientPatch) {
  const c = await ex.query.clients.findFirst({ where: eq(schema.clients.id, clientId) });
  if (!c || c.deletedAt) throw notFound("Клієнта");
  const keys = Object.keys(patch).filter((k): k is (typeof EDITABLE)[number] => (EDITABLE as readonly string[]).includes(k));
  if (expected) {
    const conflicts = keys.filter((k) => k in expected && JSON.stringify(c[k] ?? null) !== JSON.stringify(expected[k] ?? null))
      .map((k) => ({ field: k, current: c[k] ?? null, yours: patch[k] }));
    if (conflicts.length) throw new ConflictError("Поки ви редагували, ці поля змінив інший користувач", { conflicts });
  }
  const set: Record<string, unknown> = {};
  for (const k of keys) set[k] = patch[k];
  if (set.customFields) {
    // Додаткові поля зливаються з наявними; зашифрований паспорт змінюється лише окремим запитом
    const cur = (c.customFields as Record<string, unknown>) ?? {};
    const next = { ...cur, ...(set.customFields as Record<string, unknown>) };
    if ("passportEnc" in cur) next.passportEnc = cur.passportEnc; else delete next.passportEnc;
    set.customFields = next;
  }
  if (!Object.keys(set).length) return c;
  const [u] = await ex.update(schema.clients).set({ ...set, updatedAt: new Date() }).where(eq(schema.clients.id, clientId)).returning();
  await recordFieldChanges(ex, actor, "client", clientId, c as Record<string, unknown>, set);
  return u!;
}

/** Додати телефон/email вручну. Якщо він уже є в іншого клієнта - підказка дубля. */
export async function addManualContact(ex: Executor, actor: Actor, clientId: string, kind: ContactKind, raw: string) {
  const value = kind === "phone" ? normalizePhone(raw) : normalizeEmail(raw);
  if (!value) throw new AppError("bad_contact", kind === "phone" ? "Невірний формат телефону" : "Невірний формат email");
  const others = (await findClientsByContact(ex, kind, value)).filter((r) => r.clientId !== clientId);
  await addContact(ex, clientId, kind, value, "manual");
  for (const o of others) await suggestDuplicate(ex, clientId, o.clientId, `Однаковий ${kind === "phone" ? "телефон" : "email"}: ${value}`);
  await audit(ex, actor, "client.contact_add", "client", clientId, { kind });
  return { value, duplicates: others.map((o) => o.clientId) };
}

export async function getClientCard(ex: Executor, clientId: string) {
  const id = await resolveClientId(ex, clientId);
  const c = await ex.query.clients.findFirst({ where: eq(schema.clients.id, id) });
  if (!c) throw notFound("Клієнта");
  const [contacts, identities, deals, touchpoints, tags] = await Promise.all([
    ex.select().from(schema.clientContacts).where(eq(schema.clientContacts.clientId, id)),
    ex.select({ identity: schema.channelIdentities, account: schema.channelAccounts }).from(schema.channelIdentities)
      .innerJoin(schema.channelAccounts, eq(schema.channelAccounts.id, schema.channelIdentities.channelAccountId))
      .where(eq(schema.channelIdentities.clientId, id)),
    ex.select().from(schema.deals).where(and(eq(schema.deals.clientId, id), isNull(schema.deals.deletedAt))).orderBy(desc(schema.deals.createdAt)),
    ex.select().from(schema.touchpoints).where(eq(schema.touchpoints.clientId, id)).orderBy(desc(schema.touchpoints.occurredAt)),
    ex.select({ code: schema.tags.code, name: schema.tags.name, color: schema.tags.color }).from(schema.clientTags)
      .innerJoin(schema.tags, eq(schema.tags.id, schema.clientTags.tagId)).where(eq(schema.clientTags.clientId, id)),
  ]);
  const mergeRows = await ex.select().from(schema.clientMerges)
    .where(and(eq(schema.clientMerges.primaryClientId, id), isNull(schema.clientMerges.undoneAt))).orderBy(desc(schema.clientMerges.createdAt));
  const mergedNames = mergeRows.length
    ? await ex.select({ id: schema.clients.id, displayName: schema.clients.displayName }).from(schema.clients).where(inArray(schema.clients.id, mergeRows.map((m) => m.mergedClientId)))
    : [];
  const merges = mergeRows.map((m) => ({
    id: m.id, mergedClientId: m.mergedClientId, reason: m.reason, createdAt: m.createdAt,
    mergedName: mergedNames.find((n) => n.id === m.mergedClientId)?.displayName ?? "—",
  }));
  // Та сама людина в тому самому акаунті двічі (архів Instagram + Zernio) - показуємо один раз (запис 81)
  const nick = (v: string | null | undefined) => (v ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const past = (i: { identity: { externalUserId: string } }) => /^(archive|kommo):/.test(i.identity.externalUserId);
  const seen = new Set<string>();
  const uniq = [...identities].sort((a, b) => Number(past(a)) - Number(past(b)))
    .filter((i) => {
      if (past(i) && identities.some((o) => o.account.id === i.account.id && !past(o))) return false;
      const k = `${i.account.id}:${nick(i.identity.username) || i.identity.externalUserId}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  return { client: c, contacts, identities: uniq, deals, touchpoints: await withAdNames(ex, touchpoints), tags, merges, kommo: await kommoLeadsOf(ex, id) };
}

/** Угоди людини в інших воронках Kommo (запис 129): на дошці їх немає, але це її історія з компанією */
export async function kommoLeadsOf(ex: Executor, clientId: string) {
  return await ex.execute(sql`select l.lead_id as id, l.pipeline, l.status, l.created_at as "createdAt" from kommo_contacts k join kommo_leads l on l.contact_id = k.contact_id
    where k.client_id = ${clientId} and not exists (select 1 from deals d where d.client_id = ${clientId} and d.deleted_at is null and d.custom_fields->'kommo'->>'leadId' = l.lead_id::text)
    order by l.created_at limit 30`) as unknown as { id: number; pipeline: string; status: string; createdAt: string }[];
}

/** Назви оголошення, кампанії й групи з довідника рекламного кабінету, якщо в дотику лише ID */
export async function withAdNames<T extends { adId: string | null; adTitle: string | null; campaignName: string | null; adsetName: string | null }>(ex: Executor, tps: T[]): Promise<T[]> {
  const ids = [...new Set(tps.filter((t) => t.adId && (!t.adTitle || !t.campaignName || !t.adsetName)).map((t) => t.adId!))];
  if (!ids.length) return tps;
  const ads = await ex.select({ adId: schema.adCatalog.adId, adName: schema.adCatalog.adName, campaignName: schema.adCatalog.campaignName, adsetName: schema.adCatalog.adsetName })
    .from(schema.adCatalog).where(inArray(schema.adCatalog.adId, ids));
  const by = new Map(ads.map((a) => [a.adId, a]));
  return tps.map((t) => {
    const a = t.adId ? by.get(t.adId) : undefined;
    return a ? { ...t, adTitle: t.adTitle ?? a.adName, campaignName: t.campaignName ?? a.campaignName, adsetName: t.adsetName ?? a.adsetName } : t;
  });
}

export async function searchClients(ex: Executor, q: string, limit = 30, scope: SQL | null = null) {
  const term = q.trim();
  const phone = normalizePhone(term);
  const conds = [isNull(schema.clients.deletedAt)];
  if (scope) conds.push(scope);
  if (term) {
    const like = `%${term}%`;
    const byContact = ex.select({ id: schema.clientContacts.clientId }).from(schema.clientContacts)
      .where(eq(schema.clientContacts.value, phone ?? term.toLowerCase()));
    const byUsername = ex.select({ id: schema.channelIdentities.clientId }).from(schema.channelIdentities)
      .where(ilike(schema.channelIdentities.username, term.replace(/^@/, "")));
    conds.push(or(ilike(schema.clients.displayName, like), inArray(schema.clients.id, byContact), inArray(schema.clients.id, byUsername))!);
  }
  return ex.select().from(schema.clients).where(and(...conds)).orderBy(desc(schema.clients.lastActivityAt)).limit(limit);
}

export async function listDuplicateSuggestions(ex: Executor, limit = 100, clientId?: string) {
  const conds = [eq(schema.duplicateSuggestions.status, "open")];
  if (clientId) conds.push(or(eq(schema.duplicateSuggestions.clientA, clientId), eq(schema.duplicateSuggestions.clientB, clientId))!);
  // Самого прізвища для масового обʼєднання замало: така підказка лише в картці людини (запис 151)
  else conds.push(ne(schema.duplicateSuggestions.reason, SURNAME_ONLY));
  const rows = await ex.select().from(schema.duplicateSuggestions).where(and(...conds))
    .orderBy(desc(schema.duplicateSuggestions.createdAt)).limit(limit);
  const ids = [...new Set(rows.flatMap((r) => [r.clientA, r.clientB]))];
  const names = ids.length
    ? await ex.select({ id: schema.clients.id, displayName: schema.clients.displayName, mergedIntoId: schema.clients.mergedIntoId, customerSince: schema.clients.customerSince }).from(schema.clients).where(inArray(schema.clients.id, ids))
    : [];
  const byId = new Map(names.map((n) => [n.id, n]));
  // Підказки, де одну з карток уже обʼєднано, не показуємо. Першою (вона лишається) - картка з бронею: там ПІБ з договору
  return rows.filter((r) => !byId.get(r.clientA)?.mergedIntoId && !byId.get(r.clientB)?.mergedIntoId).map((r) =>
    (!byId.get(r.clientA)?.customerSince && byId.get(r.clientB)?.customerSince ? { ...r, clientA: r.clientB, clientB: r.clientA } : r)).map((r) => ({
    ...r, nameA: byId.get(r.clientA)?.displayName ?? "—", nameB: byId.get(r.clientB)?.displayName ?? "—", noChat: noChatHint(r.reason),
  }));
}

/**
 * Одна підказка дубля з масової обробки (запис 106): обʼєднати (у першу картку пари) або «не обʼєднувати».
 * Якщо одну з карток уже обʼєднано іншою парою - беремо картку, куди її влито; якщо це та сама людина - підказку закрито.
 */
export async function resolveDuplicate(ex: Executor, actor: Actor, id: string, action: "merge" | "dismiss") {
  const d = await ex.query.duplicateSuggestions.findFirst({ where: eq(schema.duplicateSuggestions.id, id) });
  if (!d || d.status !== "open") return "skipped" as const;
  if (action === "dismiss") { await dismissDuplicate(ex, actor, id); return "dismissed" as const; }
  const a = await resolveClientId(ex, d.clientA);
  const b = await resolveClientId(ex, d.clientB);
  if (a === b) {
    await ex.update(schema.duplicateSuggestions).set({ status: "merged" }).where(eq(schema.duplicateSuggestions.id, id));
    return "merged" as const;
  }
  const [ca, cb] = await Promise.all([a, b].map((x) => ex.query.clients.findFirst({ where: eq(schema.clients.id, x), columns: { customerSince: true } })));
  if (!ca?.customerSince && cb?.customerSince) await mergeClients(ex, actor, b, a, d.reason);
  else await mergeClients(ex, actor, a, b, d.reason);
  await ex.update(schema.duplicateSuggestions).set({ status: "merged" }).where(eq(schema.duplicateSuggestions.id, id));
  return "merged" as const;
}

export async function dismissDuplicate(ex: Executor, actor: Actor, id: string) {
  await ex.update(schema.duplicateSuggestions).set({ status: "dismissed" }).where(eq(schema.duplicateSuggestions.id, id));
  await audit(ex, actor, "duplicate.dismiss", "duplicate", id);
}

export async function setClientTag(ex: Executor, actor: Actor, clientId: string, tagCode: string, on: boolean) {
  const t = await ex.query.tags.findFirst({ where: eq(schema.tags.code, tagCode) });
  if (!t) throw notFound("Мітку");
  if (on) await ex.insert(schema.clientTags).values({ clientId, tagId: t.id, addedByUserId: actor.userId }).onConflictDoNothing();
  else await ex.delete(schema.clientTags).where(and(eq(schema.clientTags.clientId, clientId), eq(schema.clientTags.tagId, t.id)));
}
