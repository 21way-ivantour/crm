/**
 * Обробка вхідних подій: повідомлення, редагування, видалення, рекламні переходи, підписки, заявки.
 * Кожна подія обробляється в одній транзакції; повторна доставка тієї самої події нічого не дублює.
 */
import { and, asc, desc, eq, gte, isNull, ne, sql } from "drizzle-orm";
import { guideFromMessage } from "./guides";
import { db, schema, type Executor } from "../db/client";
import { extractContacts, normalizeEmail, normalizePhone, normalizeUsername } from "../lib/contacts";
import type {
  AccountRef, ContactInfo, DeleteEvent, EditEvent, LeadEvent, MessageEvent, NormalizedEvent, ReactionEvent, ReferralEvent, SubscriptionEvent,
} from "../connectors/types";
import { cachedUnipileChat } from "../connectors/remote";
import { telegramAvatarPath } from "../connectors/unipile";
import { addContact, createClient, findClientsByContact, mergeClients, suggestDuplicate } from "./clients";
import { SYSTEM } from "./audit";
import { bumpDealOnInbound, createDeal, findOpenDeal, hasEarlierDeals, onManagerReply, tagDeal } from "./deals";
import { ctaReferral } from "./cta";
import { fixFirstContact } from "./firstContact";
import { detectMailing, mailedWithoutDeal, repliedToMailing } from "./mailing";
import { refreshSignals } from "./signals";
import { loadState, saveState } from "./syncState";
import { takeBack } from "./unfold";
import { adForShare } from "./adMatch";
import { STAGE } from "./refs";
import { mainAd } from "./adTwins";
import {
  classifyAd, isAdReferral, matchDirection, loadDirections, recordTouchpoint, tagForInquiry, type InquiryType, type Referral,
} from "./touchpoints";

/** Повідомлення без тексту, якому ще не знайдено копію з іншого джерела (m - рядок messages) */
export const FREE_FILE = sql.raw(`(m.meta->>'dupOf') is null and (m.meta->>'twinId') is null and coalesce(m.meta->>'archive', '') <> 'true' and (m.meta->>'type') is null`);

/** Скільки часу рекламний перехід «чекає» на перше повідомлення, щоб угода отримала рекламне джерело */
const REFERRAL_WINDOW_MS = 24 * 3600_000;
/** Якщо рекламний перехід прийшов уже після створення угоди - перекласифікуємо, якщо угода свіжа */
const RECLASSIFY_WINDOW_MS = 30 * 60_000;

export type IngestResult = { status: "done" | "ignored" | "duplicate"; clientId?: string | null; dealId?: string | null; messageId?: string | null };

export async function ensureAccount(ex: Executor, ref: AccountRef) {
  const found = await ex.query.channelAccounts.findFirst({
    where: and(eq(schema.channelAccounts.provider, ref.provider), eq(schema.channelAccounts.externalId, ref.accountExternalId)),
  });
  if (found) {
    await ex.update(schema.channelAccounts).set({ lastEventAt: new Date() }).where(eq(schema.channelAccounts.id, found.id));
    return found;
  }
  const [a] = await ex.insert(schema.channelAccounts).values({
    provider: ref.provider, platform: ref.platform, externalId: ref.accountExternalId,
    name: ref.accountName ?? `${ref.platform} ${ref.accountExternalId}`, lastEventAt: new Date(),
  }).onConflictDoNothing().returning();
  return a ?? (await ex.query.channelAccounts.findFirst({
    where: and(eq(schema.channelAccounts.provider, ref.provider), eq(schema.channelAccounts.externalId, ref.accountExternalId)),
  }))!;
}

/**
 * Знаходить або створює особу в каналі і клієнта.
 * Порядок склейки: та сама особа → тимчасова особа з ChatPlace за username → той самий Telegram ID в іншому нашому акаунті →
 * той самий username Instagram/Telegram в іншому нашому акаунті → телефон/email з профілю → новий клієнт.
 */
export async function resolveIdentity(ex: Executor, account: typeof schema.channelAccounts.$inferSelect, contact: ContactInfo, at: Date, provisional = false) {
  const username = normalizeUsername(contact.username);
  const phone = normalizePhone(contact.phone ?? (account.platform === "whatsapp" ? contact.externalUserId : null));
  const email = normalizeEmail(contact.email);

  let identity = await ex.query.channelIdentities.findFirst({
    where: and(eq(schema.channelIdentities.channelAccountId, account.id), eq(schema.channelIdentities.externalUserId, contact.externalUserId)),
  });

  if (!identity && username && !provisional) {
    const prov = await ex.query.channelIdentities.findFirst({
      where: and(eq(schema.channelIdentities.channelAccountId, account.id), eq(schema.channelIdentities.username, username), eq(schema.channelIdentities.isProvisional, true)),
    });
    if (prov) {
      [identity] = await ex.update(schema.channelIdentities).set({ externalUserId: contact.externalUserId, isProvisional: false })
        .where(eq(schema.channelIdentities.id, prov.id)).returning();
    }
  }

  let clientId = identity?.clientId ?? null;
  let matchedBy: string | null = identity ? "identity" : null;

  if (!clientId && (account.platform === "telegram") && !provisional) {
    const other = await ex.select({ clientId: schema.channelIdentities.clientId }).from(schema.channelIdentities)
      .innerJoin(schema.channelAccounts, eq(schema.channelAccounts.id, schema.channelIdentities.channelAccountId))
      .where(and(eq(schema.channelAccounts.platform, "telegram"), eq(schema.channelIdentities.externalUserId, contact.externalUserId))).limit(1);
    if (other[0]) { clientId = other[0].clientId; matchedBy = "telegram_id"; }
  }
  if (!clientId && username && (account.platform === "instagram" || account.platform === "telegram")) {
    const other = await ex.select({ clientId: schema.channelIdentities.clientId }).from(schema.channelIdentities)
      .innerJoin(schema.channelAccounts, eq(schema.channelAccounts.id, schema.channelIdentities.channelAccountId))
      .where(and(eq(schema.channelAccounts.platform, account.platform), eq(schema.channelIdentities.username, username))).limit(1);
    if (other[0]) { clientId = other[0].clientId; matchedBy = "username"; }
  }
  if (!clientId && phone) {
    const m = await findClientsByContact(ex, "phone", phone, true);
    if (m[0]) { clientId = m[0].clientId; matchedBy = "phone"; }
  }
  if (!clientId && email) {
    const m = await findClientsByContact(ex, "email", email, true);
    if (m[0]) { clientId = m[0].clientId; matchedBy = "email"; }
  }

  let createdClient = false;
  if (!clientId) {
    const c = await createClient(ex, SYSTEM, {
      displayName: contact.displayName || (username ? `@${username}` : phone ?? "Новий клієнт"),
      phone, email, origin: "profile", firstTouchAt: at,
    });
    clientId = c.id;
    createdClient = true;
  }

  if (!identity) {
    const [ins] = await ex.insert(schema.channelIdentities).values({
      clientId, channelAccountId: account.id, externalUserId: contact.externalUserId, isProvisional: provisional,
      username, displayName: contact.displayName ?? null, phone, avatarUrl: contact.avatarUrl ?? null,
      profileFetchedAt: contact.avatarUrl || contact.displayName ? at : null,
    }).onConflictDoNothing().returning();
    identity = ins ?? (await ex.query.channelIdentities.findFirst({
      where: and(eq(schema.channelIdentities.channelAccountId, account.id), eq(schema.channelIdentities.externalUserId, contact.externalUserId)),
    }))!;
    clientId = identity.clientId;
  } else if ((username && identity.username !== username) || (contact.displayName && identity.displayName !== contact.displayName) || (phone && !identity.phone)
    || (contact.avatarUrl && identity.avatarUrl !== contact.avatarUrl)) {
    await ex.update(schema.channelIdentities).set({
      username: username ?? identity.username, displayName: contact.displayName ?? identity.displayName, phone: phone ?? identity.phone,
      avatarUrl: contact.avatarUrl ?? identity.avatarUrl, ...(contact.avatarUrl ? { profileFetchedAt: at } : {}),
    }).where(eq(schema.channelIdentities.id, identity.id));
  }
  await refreshClientProfile(ex, clientId, { displayName: contact.displayName ?? null, username, avatarUrl: contact.avatarUrl ?? null });

  // Контакти з профілю: якщо вже належать іншому клієнту - автоматична склейка (старша картка головна)
  if (!createdClient) {
    for (const [kind, value] of [["phone", phone], ["email", email]] as const) {
      if (!value) continue;
      const owners = (await findClientsByContact(ex, kind, value, true)).filter((o) => o.clientId !== clientId);
      if (owners[0]) {
        clientId = await autoMerge(ex, clientId, owners[0].clientId, `Однаковий ${kind === "phone" ? "телефон" : "email"} у профілі: ${value}`);
      } else {
        await addContact(ex, clientId, kind, value, "profile");
      }
    }
  }
  return { identity, clientId, createdClient, matchedBy };
}

/** Імʼя-заглушка, яке можна замінити справжнім імʼям з профілю */
export function isPlaceholderName(name: string | null | undefined) {
  if (!name) return true;
  const n = name.trim();
  return n === "" || n === "Новий клієнт" || n.startsWith("@") || /^\+?\d[\d\s-]{5,}$/.test(n);
}

/**
 * Дані профілю з месенджера → картка клієнта: справжнє імʼя замінює заглушку («Новий клієнт», «@нік»),
 * аватарка оновлюється. Імʼя, яке менеджер ввів вручну, не перезаписується.
 */
export async function refreshClientProfile(ex: Executor, clientId: string, p: { displayName: string | null; username: string | null; avatarUrl: string | null }) {
  const c = await ex.query.clients.findFirst({ where: eq(schema.clients.id, clientId), columns: { displayName: true, avatarUrl: true } });
  if (!c) return;
  const set: Record<string, unknown> = {};
  let newName: string | null = null;
  if (isPlaceholderName(c.displayName)) {
    if (p.displayName && !isPlaceholderName(p.displayName)) newName = p.displayName.trim();
    else if (p.username && c.displayName !== `@${p.username}` && (c.displayName === "Новий клієнт" || !c.displayName)) newName = `@${p.username}`;
  }
  if (newName && newName !== c.displayName) set.displayName = newName;
  if (p.avatarUrl && p.avatarUrl !== c.avatarUrl) set.avatarUrl = p.avatarUrl;
  if (!Object.keys(set).length) return;
  await ex.update(schema.clients).set({ ...set, updatedAt: new Date() }).where(eq(schema.clients.id, clientId));
  if (newName && c.displayName) {
    // Назви угод виду «@нік · Ісландія» → «Імʼя · Ісландія»
    await ex.execute(sql`update deals set title = ${newName} || substr(title, ${c.displayName.length + 1})
      where client_id = ${clientId} and left(title, ${c.displayName.length}) = ${c.displayName}`);
  }
}

async function autoMerge(ex: Executor, a: string, b: string, reason: string): Promise<string> {
  const [ca, cb] = await Promise.all([
    ex.query.clients.findFirst({ where: eq(schema.clients.id, a) }),
    ex.query.clients.findFirst({ where: eq(schema.clients.id, b) }),
  ]);
  const [primary, merged] = (ca!.createdAt <= cb!.createdAt) ? [a, b] : [b, a];
  await mergeClients(ex, SYSTEM, primary, merged, reason);
  return primary;
}

/** Телефони/email з тексту повідомлення - лише підказки, без автоматичної склейки */
async function contactsFromText(ex: Executor, clientId: string, text: string | null) {
  const { phones, emails } = extractContacts(text);
  for (const [kind, list] of [["phone", phones], ["email", emails]] as const) {
    for (const v of list) {
      const owners = (await findClientsByContact(ex, kind, v)).filter((o) => o.clientId !== clientId);
      for (const o of owners) await suggestDuplicate(ex, clientId, o.clientId, `${kind === "phone" ? "Телефон" : "Email"} ${v} з переписки збігається`);
      await addContact(ex, clientId, kind, v, "text");
    }
  }
}

/** Особистий чат людини в акаунті один. Службові «розмови» (коментарі, заявки, архів) - окремо */
const isSpecialChat = (externalId: string) => /^(comments|lead|archive|kommo):/.test(externalId);

/**
 * Другий ID того самого чату (запис 128): вебхук Zernio і список чатів називають одну розмову по-різному, через що кожне
 * повідомлення зберігалося двічі. Якщо в цієї людини вже є чат у цьому акаунті, новий ID стає його псевдонімом (merged_into_id).
 */
export async function aliasConversation(ex: Executor, accountId: string, externalId: string, identityId: string | null): Promise<string | null> {
  if (!identityId || isSpecialChat(externalId)) return null;
  const same = await ex.select({ id: schema.conversations.id, externalId: schema.conversations.externalId, clientId: schema.conversations.clientId })
    .from(schema.conversations).where(and(eq(schema.conversations.channelAccountId, accountId), eq(schema.conversations.identityId, identityId),
      eq(schema.conversations.kind, "direct"), isNull(schema.conversations.mergedIntoId))).orderBy(asc(schema.conversations.createdAt)).for("update");
  if (same.some((c) => c.externalId === externalId)) return null;
  const main = same.find((c) => !isSpecialChat(c.externalId));
  if (!main) return null;
  await ex.insert(schema.conversations).values({
    channelAccountId: accountId, externalId, kind: "direct", identityId, clientId: main.clientId, mergedIntoId: main.id, historySyncedAt: new Date(),
  }).onConflictDoNothing();
  return main.id;
}

async function upsertConversation(ex: Executor, accountId: string, ev: MessageEvent, identityId: string | null, clientId: string | null): Promise<typeof schema.conversations.$inferSelect & { via?: string }> {
  if (ev.conversationKind === "direct") await aliasConversation(ex, accountId, ev.conversationExternalId, identityId);
  const [c] = await ex.insert(schema.conversations).values({
    channelAccountId: accountId, externalId: ev.conversationExternalId, kind: ev.conversationKind,
    identityId, clientId, title: ev.groupTitle ?? null,
  }).onConflictDoUpdate({
    target: [schema.conversations.channelAccountId, schema.conversations.externalId],
    set: {
      identityId: sql`coalesce(${schema.conversations.identityId}, excluded.identity_id)`,
      clientId: sql`coalesce(${schema.conversations.clientId}, excluded.client_id)`,
      title: sql`coalesce(excluded.title, ${schema.conversations.title})`,
    },
  }).returning();
  // Розмову злито з іншою (дубль того самого чату) - нові повідомлення йдуть туди (записи 80-81)
  if (c!.mergedIntoId) {
    const [target] = await ex.select().from(schema.conversations).where(eq(schema.conversations.id, c!.mergedIntoId)).for("update");
    // Чат іншого профілю тієї самої людини: памʼятаємо, звідки повідомлення, на випадок розʼєднання картки
    if (target) return c!.identityId && c!.identityId !== target.identityId ? { ...target, via: c!.id } : target;
  }
  return c!;
}

/** Невикористаний рекламний перехід клієнта за останні 24 години */
async function pendingAdTouchpoint(ex: Executor, clientId: string, at: Date) {
  return ex.query.touchpoints.findFirst({
    where: and(eq(schema.touchpoints.clientId, clientId), isNull(schema.touchpoints.dealId),
      gte(schema.touchpoints.occurredAt, new Date(at.getTime() - REFERRAL_WINDOW_MS)),
      sql`${schema.touchpoints.inquiryType} in ('ad_cold','ad_retarget','ad_lookalike','ad_other')`),
    orderBy: desc(schema.touchpoints.occurredAt),
  });
}

async function adTouchpoint(ex: Executor, clientId: string, accountId: string | null, referral: Referral, at: Date, dealId: string | null) {
  const cls = await classifyAd(ex, referral);
  return recordTouchpoint(ex, {
    clientId, dealId, occurredAt: at, channelAccountId: accountId, referral,
    inquiryType: cls.inquiryType, audience: cls.audience, geo: cls.geo, directionId: cls.directionId,
    campaignId: cls.campaignId, campaignName: cls.campaignName, adsetId: cls.adsetId, adsetName: cls.adsetName,
  });
}

const AD_TYPES = new Set(["ad_cold", "ad_retarget", "ad_lookalike", "ad_other"]);
export const isAdInquiry = (t: string | null | undefined) => !!t && AD_TYPES.has(t);

/**
 * Угода отримала рекламне джерело пізніше, ніж була створена (перехід прийшов окремою подією, або реклама стала відома
 * з картки розмови Zernio, або з догрузки історії). Якщо угода свіжа і не рекламна - перекласифікуємо (запис 39).
 */
export async function applyAdToDeal(ex: Executor, dealId: string, clientId: string, accountId: string | null, ref: Referral, at: Date, maxAgeMs = 3 * 86400_000) {
  // Варіант «…_Group_1» - це те саме оголошення: інакше одна людина отримала б два дотики (запис 151)
  const referral = await mainAd(ex, ref, at);
  const deal = await ex.query.deals.findFirst({ where: eq(schema.deals.id, dealId) });
  if (!deal) return null;
  const existing = await ex.query.touchpoints.findFirst({
    where: and(eq(schema.touchpoints.dealId, dealId), sql`${schema.touchpoints.inquiryType} in ('ad_cold','ad_retarget','ad_lookalike','ad_other')`,
      referral.adId ? eq(schema.touchpoints.adId, referral.adId) : sql`true`),
  });
  if (existing && isAdInquiry(deal.inquiryType)) return existing;
  const tp = existing ?? await adTouchpoint(ex, clientId, accountId, referral, at, dealId);
  const fresh = Math.abs(deal.createdAt.getTime() - at.getTime()) <= maxAgeMs;
  if (!isAdInquiry(deal.inquiryType) && fresh && deal.inquiryType !== "subscription" && deal.inquiryType !== "site" && deal.inquiryType !== "lead_form" && deal.inquiryType !== "threads") {
    const was = deal.inquiryType;
    await ex.update(schema.deals).set({
      inquiryType: tp.inquiryType, firstTouchpointId: tp.id, lastTouchpointId: tp.id, directionId: deal.directionId ?? tp.directionId,
    }).where(eq(schema.deals.id, dealId));
    for (const code of ["organic", "outbound"]) {
      if (was !== code) continue;
      const t = await ex.query.tags.findFirst({ where: eq(schema.tags.code, code) });
      if (t) await ex.delete(schema.dealTags).where(and(eq(schema.dealTags.dealId, dealId), eq(schema.dealTags.tagId, t.id)));
    }
    await ex.delete(schema.touchpoints).where(and(eq(schema.touchpoints.dealId, dealId), sql`${schema.touchpoints.inquiryType} in ('organic','outbound','repeat')`, ne(schema.touchpoints.id, tp.id)));
  } else {
    await ex.update(schema.deals).set({ lastTouchpointId: tp.id }).where(eq(schema.deals.id, dealId));
  }
  await tagDeal(ex, dealId, tagForInquiry(tp.inquiryType));
  return tp;
}

/** Вхідне від клієнта: знайти/підняти угоду або створити нову з правильним джерелом */
async function dealForInbound(ex: Executor, clientId: string, accountId: string, at: Date, referral: Referral | null | undefined, textForDirection: string | null, hint?: "comment" | null): Promise<string | null> {
  // «Поза воронкою»: переписка зберігається, але угоди не створюються і не піднімаються
  if (await isExcluded(ex, clientId)) return null;
  // Відкрита угода в будь-якій воронці (продаж, продукт, повторні) - піднімаємо її, нову не створюємо
  const open = await findOpenDeal(ex, clientId);
  if (open) {
    if (hint === "comment") await tagDeal(ex, open.id, "comment");
    if (referral && isAdReferral(referral)) await applyAdToDeal(ex, open.id, clientId, accountId, referral, at);
    else if (hint !== "comment") {
      // Шлях клієнта (запис 94): підписався, а потім написав сам - фіксуємо це окремим кроком, без ручних міток
      const st = await ex.query.stages.findFirst({ where: eq(schema.stages.id, open.stageId) });
      if (st?.code === STAGE.subscribed) {
        const tp = await recordTouchpoint(ex, { clientId, occurredAt: at, channelAccountId: accountId, inquiryType: "organic", referral: null });
        await ex.update(schema.touchpoints).set({ dealId: open.id }).where(eq(schema.touchpoints.id, tp.id));
        await ex.update(schema.deals).set({ lastTouchpointId: tp.id }).where(eq(schema.deals.id, open.id));
      }
    }
    await bumpDealOnInbound(ex, open.id, at);
    return open.id;
  }
  // Немає відкритої угоди - нова
  let tp = referral && isAdReferral(referral) ? await adTouchpoint(ex, clientId, accountId, referral, at, null) : await pendingAdTouchpoint(ex, clientId, at);
  const repeat = await hasEarlierDeals(ex, clientId);
  let inquiryType: InquiryType = tp?.inquiryType ?? (hint === "comment" ? "comment" : repeat ? "repeat" : "organic");
  if (!tp) {
    tp = await recordTouchpoint(ex, { clientId, occurredAt: at, channelAccountId: accountId, inquiryType, referral: referral ?? null });
  }
  let directionId = tp.directionId;
  if (!directionId && textForDirection) directionId = matchDirection(textForDirection, await loadDirections(ex));
  const { deal } = await createDeal(ex, SYSTEM, {
    clientId, inquiryType, isRepeat: repeat, directionId, at, touchpointId: tp.id, stageCode: STAGE.newInquiry,
  });
  await ex.update(schema.touchpoints).set({ dealId: deal.id }).where(eq(schema.touchpoints.id, tp.id));
  if (repeat && inquiryType !== "repeat") await tagDeal(ex, deal.id, "repeat");
  if (hint === "comment") await tagDeal(ex, deal.id, "comment");
  if (await repliedToMailing(ex, clientId, at)) await tagDeal(ex, deal.id, "mailing");
  await ex.update(schema.deals).set({ unreadCount: 1 }).where(eq(schema.deals.id, deal.id));
  if (inquiryType === "organic") await fixFirstContact(ex, clientId);
  return deal.id;
}

/**
 * Менеджер написав першим (запис 26): переписка без угоди не лишається - створюється угода «В роботі»,
 * відповідальний - той, хто написав. Автоматика (боти, розсилки) угод не створює.
 */
export async function dealForOutbound(ex: Executor, clientId: string, accountId: string, at: Date, userId: string | null, text: string | null = null): Promise<string | null> {
  if (await isExcluded(ex, clientId)) return null;
  const mailing = await detectMailing(ex, { clientId, text, at });
  const open = await findOpenDeal(ex, clientId);
  if (open) { await onManagerReply(ex, open.id, at, userId); return open.id; }
  const repeat = await hasEarlierDeals(ex, clientId);
  const tp = await recordTouchpoint(ex, { clientId, occurredAt: at, channelAccountId: accountId, inquiryType: "outbound", referral: null });
  const { deal } = await createDeal(ex, SYSTEM, {
    clientId, inquiryType: "outbound", isRepeat: repeat, at, touchpointId: tp.id, stageCode: STAGE.inWork, responsibleUserId: userId,
  });
  await ex.update(schema.touchpoints).set({ dealId: deal.id }).where(eq(schema.touchpoints.id, tp.id));
  await ex.update(schema.deals).set({ firstResponseAt: at }).where(eq(schema.deals.id, deal.id));
  if (mailing) await tagDeal(ex, deal.id, "mailing");
  await fixFirstContact(ex, clientId);
  return deal.id;
}

/** Угоди отримувачам розсилок, які залишились без неї 23.12 (запис 131) */
export async function runMissedMailings(): Promise<number> {
  const st = await loadState<{ done?: boolean }>(db, "missed_mailings");
  if (st.done) return 0;
  const rows = await mailedWithoutDeal(db);
  for (const r of rows) await db.transaction((tx) => dealForOutbound(tx, r.client_id, r.account, new Date(r.at), null, r.text));
  if (!rows.length) await saveState(db, "missed_mailings", { done: true });
  return rows.length;
}

/**
 * Unipile v2 не каже в події, чи це особистий діалог, чи група, і хто співрозмовник, коли пише менеджер.
 * Для відомої розмови беремо з бази, для нової - питаємо Unipile (з кешем).
 */
async function resolveChat(ex: Executor, account: typeof schema.channelAccounts.$inferSelect, ev: MessageEvent | ReactionEvent): Promise<{ kind: "direct" | "group" | "channel"; title: string | null; contact: ContactInfo | null }> {
  const conv = await ex.query.conversations.findFirst({
    where: and(eq(schema.conversations.channelAccountId, account.id), eq(schema.conversations.externalId, ev.conversationExternalId)),
  });
  if (conv) {
    let contact = ev.contact;
    if (conv.kind === "direct" && conv.identityId && (!contact || ("message" in ev && ev.message.direction === "out"))) {
      const idn = await ex.query.channelIdentities.findFirst({ where: eq(schema.channelIdentities.id, conv.identityId) });
      if (idn) contact = { externalUserId: idn.externalUserId };
    }
    return { kind: conv.kind, title: conv.title, contact };
  }
  const info = await cachedUnipileChat(account.externalId, ev.conversationExternalId);
  if (info.kind !== "direct") return { kind: info.kind, title: info.title, contact: ev.contact };
  const cp = info.counterpart;
  const fromEvent = ev.contact && (!cp || ev.contact.externalUserId === cp.id) ? ev.contact : null;
  const contact: ContactInfo | null = cp ? {
    externalUserId: cp.id, username: cp.username ?? fromEvent?.username ?? null, displayName: cp.name ?? fromEvent?.displayName ?? null,
    phone: cp.phone, avatarUrl: telegramAvatarPath(account.externalId, cp.id),
  } : fromEvent;
  return { kind: "direct", title: info.title, contact };
}

/**
 * Наше повідомлення, відправлене з CRM, для якого прийшло відлуння: той самий текст, відправлене за 10 хв до/після,
 * і ще не повʼязане з іншим відлунням. Файли без підпису - лише в межах 2 хв.
 */
export async function findCrmEcho(ex: Executor, conversationId: string, externalId: string, text: string | null, at: Date): Promise<string | null> {
  const window = text ? 600 : 120;
  const r = await ex.execute(sql`select id from messages where conversation_id = ${conversationId} and direction = 'out' and sender_type = 'user'
      and external_id <> ${externalId} and coalesce(meta->>'platformMessageId', '') = '' and regexp_replace(btrim(coalesce(text, '')), '\\s+', ' ', 'g') = regexp_replace(btrim(${text ?? ""}::text), '\\s+', ' ', 'g')
      and abs(extract(epoch from sent_at - ${at.toISOString()}::timestamptz)) < ${window}
    order by abs(extract(epoch from sent_at - ${at.toISOString()}::timestamptz)) limit 1`) as unknown as { id: string }[];
  return r[0]?.id ?? null;
}

/**
 * Файл, допис чи історія без тексту, що вже прийшли з іншого джерела (запис 128): той самий бік, різниця до 2 с, ID іншого виду
 * (внутрішній ID посередника - 24 шістнадцяткові знаки, ID платформи - інший) і повідомлення ще не має пари. Так альбом із кількох
 * фото не злипається: кожне фото отримує свою пару, найближчу за часом. Якщо відомий ID платформи інший - час має збігатися точно.
 */
async function findFileTwin(ex: Executor, conversationId: string, direction: "in" | "out", externalId: string, at: Date, kinds: string[]): Promise<string | null> {
  const t = at.toISOString();
  const rows = await ex.execute(sql`select m.id, coalesce((select array_agg(a.kind order by a.kind) from attachments a where a.message_id = m.id), '{}') as kinds
    from messages m where m.conversation_id = ${conversationId} and m.direction = ${direction} and coalesce(btrim(m.text), '') = ''
      and m.sent_at between ${t}::timestamptz - interval '2 seconds' and ${t}::timestamptz + interval '2 seconds'
      and ${FREE_FILE} and (m.external_id ~ '^[0-9a-f]+$') <> (${externalId}::text ~ '^[0-9a-f]+$')
      and (coalesce(m.meta->>'platformMessageId', '') in ('', m.external_id, ${externalId}) or abs(extract(epoch from m.sent_at - ${t}::timestamptz)) < 0.05)
    order by abs(extract(epoch from m.sent_at - ${t}::timestamptz)), m.created_at, m.id`) as unknown as { id: string; kinds: string[] }[];
  const want = [...kinds].sort().join();
  return (rows.find((r) => r.kinds.join() === want) ?? rows[0])?.id ?? null;
}

export async function handleMessage(ex: Executor, ev: MessageEvent): Promise<IngestResult> {
  const account = await ensureAccount(ex, ev);
  if (ev.chatLookup) {
    const chat = await resolveChat(ex, account, ev);
    // Telegram-канали (запис 61) і групи (запис 96) у CRM не потрібні
    if (chat.kind === "channel" || chat.kind === "group") return { status: "ignored" };
    ev = { ...ev, conversationKind: chat.kind, groupTitle: null, contact: chat.kind === "direct" ? chat.contact : null, chatLookup: false };
  }
  // Групові чати прибрано з CRM (запис 96): нічого не зберігаємо
  if (ev.conversationKind === "group") return { status: "ignored" };
  const m = ev.message;
  let identityId: string | null = null;
  let clientId: string | null = null;

  if (ev.conversationKind === "direct" && ev.contact) {
    const r = await resolveIdentity(ex, account, ev.contact, m.sentAt);
    identityId = r.identity.id;
    clientId = r.clientId;
  }

  const conv = await upsertConversation(ex, account.id, ev, ev.conversationKind === "direct" ? identityId : null, ev.conversationKind === "direct" ? clientId : null);
  if (conv.unfoldedFromId) await takeBack(ex, conv, conv.unfoldedFromId, m.externalId);
  // Відлуння повідомлення, відправленого з CRM: автор - користувач CRM, а не «з телефону»
  let senderType = m.senderType;
  let senderUserId: string | null = null;
  if (m.direction === "out") {
    const ob = await ex.query.outboundMessages.findFirst({ where: and(eq(schema.outboundMessages.conversationId, conv.id), eq(schema.outboundMessages.externalId, m.externalId)) });
    if (ob) { senderType = "user"; senderUserId = ob.userId; }
  }
  // Відлуння повідомлення з CRM під іншим ID (запис 80): посередник повертає його з власним ID платформи, а CRM уже зберегла
  // його з ID відповіді на відправку. Шукаємо наше повідомлення з тим самим текстом за останні хвилини і лише запамʼятовуємо ID платформи.
  if (m.direction === "out" && senderType !== "user") {
    const echo = await findCrmEcho(ex, conv.id, m.externalId, m.text, m.sentAt);
    if (echo) {
      await ex.update(schema.messages).set({ meta: sql`coalesce(${schema.messages.meta}, '{}'::jsonb) || ${JSON.stringify({ platformMessageId: m.externalId })}::jsonb` })
        .where(eq(schema.messages.id, echo));
      return { status: "duplicate", clientId };
    }
  }
  // Те саме повідомлення з іншого джерела під іншим ID (записи 80, 93, 128): вебхук і догрузка історії/списку чатів у Zernio
  // дають різні ID (внутрішній проти ID Instagram) і трохи різний час. Порядок приходу будь-який, тому перевіряємо завжди:
  // 1) збіг ID або ID платформи; 2) той самий непорожній текст у той самий бік у межах 3 хв, якщо ID іншого виду (справжній повтор
  // з того самого джерела має ID того самого виду і не губиться); 3) фото, відео, допис чи історія без тексту - пара з різних джерел.
  {
    const pmid = typeof m.meta?.platformMessageId === "string" ? m.meta.platformMessageId : null;
    const t = m.sentAt.toISOString();
    const dup = await ex.execute(sql`select id from messages where conversation_id = ${conv.id} and direction = ${m.direction}
      and (meta->>'dupOf') is null
      and (external_id = ${m.externalId} or meta->>'platformMessageId' = ${m.externalId} or meta->>'twinId' = ${m.externalId}
        ${pmid ? sql`or external_id = ${pmid} or meta->>'platformMessageId' = ${pmid} or meta->>'twinId' = ${pmid}` : sql``}
        or (coalesce(text, '') <> '' and regexp_replace(btrim(coalesce(text, '')), '\\s+', ' ', 'g') = regexp_replace(btrim(${m.text ?? ""}::text), '\\s+', ' ', 'g') and abs(extract(epoch from sent_at - ${t}::timestamptz)) < 180
          and (${ev.history ?? false}::boolean or abs(length(external_id) - length(${m.externalId}::text)) > 3 or (external_id ~ '^[0-9a-f]+$') <> (${m.externalId}::text ~ '^[0-9a-f]+$'))))
      limit 1`) as unknown as { id: string }[];
    const same = dup[0]?.id ?? (m.text?.trim() || m.meta?.type ? null : await findFileTwin(ex, conv.id, m.direction, m.externalId, m.sentAt, m.attachments.map((a) => a.kind)));
    if (same) {
      // Запамʼятовуємо другий ID: за ним прийдуть редагування, видалення й реакції
      await ex.execute(sql`update messages set meta = coalesce(meta, '{}'::jsonb) || case when coalesce(meta->>'platformMessageId', '') = ''
            then jsonb_build_object('platformMessageId', ${m.externalId}::text) else jsonb_build_object('twinId', ${m.externalId}::text) end
        where id = ${same} and external_id <> ${m.externalId} and ${m.externalId} not in (coalesce(meta->>'platformMessageId', ''), coalesce(meta->>'twinId', ''))`);
      return { status: "duplicate", clientId };
    }
  }
  const inserted = await ex.insert(schema.messages).values({
    conversationId: conv.id, clientId, externalId: m.externalId, direction: m.direction, senderType, senderUserId,
    senderExternalId: m.senderExternalId ?? null, senderName: m.senderName ?? null, text: m.text, sentAt: m.sentAt,
    source: ev.provider, replyToExternalId: m.replyToExternalId ?? null, meta: conv.via ? { ...m.meta, fromConv: conv.via } : m.meta ?? null,
  }).onConflictDoNothing().returning();
  const msg = inserted[0];
  // Старі повідомлення розмови, що прийшли без клієнта (до виправлення розбору Zernio), привʼязуємо до нього
  if (conv.clientId && ev.conversationKind === "direct") {
    await ex.update(schema.messages).set({ clientId: conv.clientId })
      .where(and(eq(schema.messages.conversationId, conv.id), isNull(schema.messages.clientId)));
  }
  if (!msg) return { status: "duplicate", clientId };

  if (m.attachments.length) {
    await ex.insert(schema.attachments).values(m.attachments.map((a) => ({
      messageId: msg.id, clientId, kind: a.kind, originalUrl: a.url ?? null, mime: a.mime ?? null, fileName: a.fileName ?? null,
      // Файли з месенджерів не завантажуємо - показуються на льоту у посередника (запис 37)
      sizeBytes: a.sizeBytes ?? null, status: a.url ? "remote" as const : "failed" as const,
    })));
  }

  const inbound = m.direction === "in";
  if (ev.history) {
    // Минула переписка: лише час останніх повідомлень, без непрочитаних і без угод
    const t = m.sentAt.toISOString();
    await ex.update(schema.conversations).set({
      lastMessageAt: sql`greatest(coalesce(${schema.conversations.lastMessageAt}, 'epoch'), ${t}::timestamptz)`,
      ...(inbound ? { lastInboundAt: sql`greatest(coalesce(${schema.conversations.lastInboundAt}, 'epoch'), ${t}::timestamptz)` }
        : { lastOutboundAt: sql`greatest(coalesce(${schema.conversations.lastOutboundAt}, 'epoch'), ${t}::timestamptz)` }),
    }).where(eq(schema.conversations.id, conv.id));
    if (clientId && ev.conversationKind === "direct") {
      await ex.update(schema.clients).set({ lastActivityAt: sql`greatest(coalesce(${schema.clients.lastActivityAt}, 'epoch'), ${t}::timestamptz)` })
        .where(eq(schema.clients.id, clientId));
    }
    return { status: "done", clientId, messageId: msg.id };
  }
  await ex.update(schema.conversations).set({
    lastMessageAt: sql`greatest(coalesce(${schema.conversations.lastMessageAt}, 'epoch'), ${m.sentAt.toISOString()}::timestamptz)`,
    ...(inbound
      ? { lastInboundAt: m.sentAt, unreadCount: sql`${schema.conversations.unreadCount} + 1` }
      : { lastOutboundAt: m.sentAt, ...(m.senderType !== "automation" ? { unreadCount: 0 } : {}) }),
  }).where(eq(schema.conversations.id, conv.id));

  let dealId: string | null = null;
  if (clientId && ev.conversationKind === "direct") {
    await ex.update(schema.clients).set({ lastActivityAt: sql`greatest(coalesce(${schema.clients.lastActivityAt}, 'epoch'), ${m.sentAt.toISOString()}::timestamptz)` })
      .where(eq(schema.clients.id, clientId));
    if (inbound) {
      await contactsFromText(ex, clientId, m.text);
      // Пересланий рекламний пост: Meta не каже, що це реклама, - звіряємо з каталогом оголошень (запис 44)
      // Заготовлений текст кнопки реклами «Написати» (записи 83-84) - теж реклама
      const referral = ev.referral ?? (m.meta && (m.meta as { share?: string }).share ? await adForShare(ex, m.meta) : null) ?? await ctaReferral(ex, clientId, m.text, m.sentAt);
      dealId = await dealForInbound(ex, clientId, account.id, m.sentAt, referral, m.text, ev.inquiryHint);
    } else if (senderType === "user" || senderType === "native_app") {
      dealId = await dealForOutbound(ex, clientId, account.id, m.sentAt, senderUserId ?? conv.assignedUserId ?? null, m.text);
    }
    // Гайди (запис 127): кодове слово від людини або посилання на гайд у нашому повідомленні (ManyChat, менеджер)
    await guideFromMessage(ex, { clientId, dealId, direction: m.direction, text: m.text, meta: m.meta ?? null, at: m.sentAt, messageId: msg.id });
    await refreshSignals(ex, [clientId]);
  }
  return { status: "done", clientId, dealId, messageId: msg.id };
}

/**
 * Реакція (запис 38): ставиться значком під повідомленням. Якщо повідомлення в CRM немає (реакція на історію,
 * на старе повідомлення) - окремий рядок «Клієнт поставив реакцію». Реакція клієнта піднімає угоду, як повідомлення.
 */
export async function handleReaction(ex: Executor, ev: ReactionEvent): Promise<IngestResult> {
  const account = await ensureAccount(ex, ev);
  if (ev.chatLookup) {
    const chat = await resolveChat(ex, account, ev);
    if (chat.kind !== "direct") return { status: "ignored" };
    if (ev.fromClient && !ev.contact) ev = { ...ev, contact: chat.contact };
  }
  const conv = await findConversation(ex, ev);
  const target = conv && ev.targetExternalId ? await ex.query.messages.findFirst({
    where: and(eq(schema.messages.conversationId, conv.id), messageIdIs([ev.targetExternalId])),
  }) : undefined;
  const side = ev.fromClient ? "client" : "us";
  if (target) {
    const meta = (target.meta ?? {}) as Record<string, unknown>;
    const reactions = { ...((meta.reactions ?? {}) as Record<string, string>) };
    if (ev.removed || !ev.emoji) delete reactions[side]; else reactions[side] = ev.emoji;
    await ex.update(schema.messages).set({ meta: { ...meta, reactions } }).where(eq(schema.messages.id, target.id));
    return { status: "done", clientId: conv!.clientId, messageId: target.id };
  }
  if (ev.removed || !ev.fromClient) return { status: "ignored" };
  // Повідомлення немає - окремий рядок; обробляємо як вхідне від клієнта
  return handleMessage(ex, {
    provider: ev.provider, platform: ev.platform, accountExternalId: ev.accountExternalId, accountName: ev.accountName,
    kind: "message", conversationExternalId: ev.conversationExternalId, conversationKind: "direct", contact: ev.contact,
    message: {
      externalId: ev.externalId, direction: "in", senderType: "client", text: null, sentAt: ev.at, attachments: [],
      meta: { type: "reaction", emoji: ev.emoji, targetExternalId: ev.targetExternalId },
    },
  });
}

async function findConversation(ex: Executor, ev: AccountRef & { conversationExternalId: string }) {
  const account = await ensureAccount(ex, ev);
  const conv = await ex.query.conversations.findFirst({
    where: and(eq(schema.conversations.channelAccountId, account.id), eq(schema.conversations.externalId, ev.conversationExternalId)),
  });
  // Розмову злито з дублем - її повідомлення вже в основній
  return conv?.mergedIntoId ? await ex.query.conversations.findFirst({ where: eq(schema.conversations.id, conv.mergedIntoId) }) ?? conv : conv;
}

/** Повідомлення за будь-яким його ID: у CRM воно могло зберегтися під ID з іншого джерела (вебхук, історія, відправка з CRM) */
export function messageIdIs(ids: (string | null | undefined)[]) {
  const list = sql.join([...new Set(ids.filter((x): x is string => !!x))].map((x) => sql`${x}`), sql`, `);
  return sql`(${schema.messages.externalId} in (${list}) or ${schema.messages.meta}->>'platformMessageId' in (${list}) or ${schema.messages.meta}->>'twinId' in (${list}))`;
}

export async function handleEdit(ex: Executor, ev: EditEvent): Promise<IngestResult> {
  const conv = await findConversation(ex, ev);
  if (!conv) return { status: "ignored" };
  const r = await ex.update(schema.messages).set({ text: ev.text, editedAt: ev.at })
    .where(and(eq(schema.messages.conversationId, conv.id), messageIdIs([ev.externalId, ev.platformMessageId]))).returning({ id: schema.messages.id });
  return { status: r.length ? "done" : "ignored" };
}

/** Видалене клієнтом повідомлення лишається в CRM з позначкою «видалено» */
export async function handleDelete(ex: Executor, ev: DeleteEvent): Promise<IngestResult> {
  const conv = await findConversation(ex, ev);
  if (!conv) return { status: "ignored" };
  const r = await ex.update(schema.messages).set({ deletedAt: ev.at })
    .where(and(eq(schema.messages.conversationId, conv.id), messageIdIs([ev.externalId, ev.platformMessageId]))).returning({ id: schema.messages.id });
  return { status: r.length ? "done" : "ignored" };
}

export async function handleReferral(ex: Executor, ev: ReferralEvent): Promise<IngestResult> {
  const account = await ensureAccount(ex, ev);
  const { clientId } = await resolveIdentity(ex, account, ev.contact, ev.at);
  const open = await findOpenDeal(ex, clientId);
  if (open) {
    await applyAdToDeal(ex, open.id, clientId, account.id, ev.referral, ev.at, RECLASSIFY_WINDOW_MS);
    return { status: "done", clientId, dealId: open.id };
  }
  // Угоди ще немає - перехід чекає першого повідомлення
  await adTouchpoint(ex, clientId, account.id, ev.referral, ev.at, null);
  return { status: "done", clientId };
}

/** Підписка (ChatPlace) створює угоду на етапі «Підписався» з датою підписки */
export async function handleSubscription(ex: Executor, ev: SubscriptionEvent): Promise<IngestResult> {
  const account = await ensureAccount(ex, ev);
  const provisional = ev.contact.externalUserId.startsWith("chatplace:");
  const { clientId } = await resolveIdentity(ex, account, ev.contact, ev.at, provisional);
  const ad = ev.referral && isAdReferral(ev.referral) ? await classifyAd(ex, ev.referral) : null;
  const tp = await recordTouchpoint(ex, {
    clientId, occurredAt: ev.at, channelAccountId: account.id, inquiryType: "subscription", referral: ev.referral ?? null,
    audience: ad?.audience ?? null, geo: ad?.geo ?? null, directionId: ad?.directionId ?? null,
    campaignName: ad?.campaignName ?? null, adsetName: ad?.adsetName ?? null,
  });
  if (await isExcluded(ex, clientId)) return { status: "done", clientId, dealId: null };
  const open = await findOpenDeal(ex, clientId);
  if (open) {
    await ex.update(schema.touchpoints).set({ dealId: open.id }).where(eq(schema.touchpoints.id, tp.id));
    await tagDeal(ex, open.id, "subscription");
    return { status: "done", clientId, dealId: open.id };
  }
  const repeat = await hasEarlierDeals(ex, clientId);
  const { deal } = await createDeal(ex, SYSTEM, {
    clientId, stageCode: STAGE.subscribed, inquiryType: "subscription", isRepeat: repeat, at: ev.at, touchpointId: tp.id,
    directionId: tp.directionId,
  });
  await ex.update(schema.touchpoints).set({ dealId: deal.id }).where(eq(schema.touchpoints.id, tp.id));
  if (ad) await tagDeal(ex, deal.id, tagForInquiry(ad.inquiryType));
  return { status: "done", clientId, dealId: deal.id };
}

/** Заявка з сайту (Tilda) або лід-форми: клієнт за телефоном/email, діалог «Сайт» із текстом заявки, угода */
export async function handleLead(ex: Executor, ev: LeadEvent): Promise<IngestResult> {
  const account = await ensureAccount(ex, ev);
  const phone = normalizePhone(ev.contact.phone);
  const email = normalizeEmail(ev.contact.email);
  const contact: ContactInfo = {
    externalUserId: phone ?? email ?? ev.contact.externalUserId, displayName: ev.contact.name ?? ev.contact.displayName ?? null, phone, email,
  };
  const { identity, clientId } = await resolveIdentity(ex, account, contact, ev.at);
  const text = [ev.formName ? `Заявка: ${ev.formName}` : "Заявка з сайту", ...Object.entries(ev.fields).map(([k, v]) => `${k}: ${v}`)].join("\n");
  const [conv] = await ex.insert(schema.conversations).values({
    channelAccountId: account.id, externalId: `lead:${identity.id}`, kind: "direct", identityId: identity.id, clientId, title: "Заявки з сайту",
  }).onConflictDoUpdate({ target: [schema.conversations.channelAccountId, schema.conversations.externalId], set: { lastMessageAt: ev.at } }).returning();
  const ins = await ex.insert(schema.messages).values({
    conversationId: conv!.id, clientId, externalId: ev.externalId, direction: "in", senderType: "client", text, sentAt: ev.at, source: ev.provider,
  }).onConflictDoNothing().returning();
  if (!ins[0]) return { status: "duplicate", clientId };
  await ex.update(schema.conversations).set({ lastMessageAt: ev.at, lastInboundAt: ev.at, unreadCount: sql`${schema.conversations.unreadCount} + 1` })
    .where(eq(schema.conversations.id, conv!.id));

  if (await isExcluded(ex, clientId)) return { status: "done", clientId, dealId: null };
  const directions = await loadDirections(ex);
  const directionId = ev.directionHint ? matchDirection(ev.directionHint, directions) : null;
  const open = await findOpenDeal(ex, clientId);
  const isAd = ev.referral && isAdReferral(ev.referral);
  const cls = isAd ? await classifyAd(ex, ev.referral!) : null;
  const inquiryType: InquiryType = ev.platform === "lead_form" ? "lead_form" : "site";
  const tp = await recordTouchpoint(ex, {
    clientId, dealId: open?.id ?? null, occurredAt: ev.at, channelAccountId: account.id, inquiryType, referral: ev.referral ?? null,
    audience: cls?.audience ?? null, geo: cls?.geo ?? null, directionId: directionId ?? cls?.directionId ?? null,
    campaignName: cls?.campaignName ?? null, adsetName: cls?.adsetName ?? null,
  });
  if (open) {
    await ex.update(schema.deals).set({ lastTouchpointId: tp.id }).where(eq(schema.deals.id, open.id));
    await bumpDealOnInbound(ex, open.id, ev.at);
    if (cls) await tagDeal(ex, open.id, tagForInquiry(cls.inquiryType));
    return { status: "done", clientId, dealId: open.id };
  }
  const repeat = await hasEarlierDeals(ex, clientId);
  const { deal } = await createDeal(ex, SYSTEM, {
    clientId, inquiryType, isRepeat: repeat, directionId: tp.directionId, at: ev.at, touchpointId: tp.id,
  });
  await ex.update(schema.touchpoints).set({ dealId: deal.id }).where(eq(schema.touchpoints.id, tp.id));
  await ex.update(schema.deals).set({ unreadCount: 1 }).where(eq(schema.deals.id, deal.id));
  if (cls) await tagDeal(ex, deal.id, tagForInquiry(cls.inquiryType));
  return { status: "done", clientId, dealId: deal.id };
}

export async function applyEvent(ex: Executor, ev: NormalizedEvent): Promise<IngestResult> {
  switch (ev.kind) {
    case "message": return handleMessage(ex, ev);
    case "message_edited": return handleEdit(ex, ev);
    case "message_deleted": return handleDelete(ex, ev);
    case "reaction": return handleReaction(ex, ev);
    case "referral": return handleReferral(ex, ev);
    case "subscription": return handleSubscription(ex, ev);
    case "lead": return handleLead(ex, ev);
    case "ignored": return { status: "ignored" };
  }
}

/** Обробити подію в окремій транзакції (для тестів і ручного запуску) */
export function ingest(ev: NormalizedEvent) {
  return db.transaction((tx) => applyEvent(tx, ev));
}

async function isExcluded(ex: Executor, clientId: string) {
  const c = await ex.query.clients.findFirst({ where: eq(schema.clients.id, clientId), columns: { excludedAt: true } });
  return !!c?.excludedAt;
}
