/**
 * Минула переписка і рекламне джерело (записи 39, 40, 41).
 * 1) Кожна нова розмова Zernio/Unipile через кілька секунд догружається з посередника: попередні повідомлення
 *    (Instagram - до 500 останніх на розмову, Telegram - уся історія) і картка розмови з рекламою.
 *    Після цього угода «Менеджер написав першим» виправляється, якщо клієнт насправді писав раніше,
 *    а «Органіка» стає рекламою, якщо Zernio знає оголошення.
 * 2) «Завантажити всю історію» акаунта: проходить список усіх чатів і створює розмови, повідомлення догружає пункт 1.
 * Файли не завантажуються - лише посилання (запис 37).
 */
import { and, asc, desc, eq, isNull, lt, or, sql } from "drizzle-orm";
import { db, schema, type Executor } from "../db/client";
import { remote } from "../connectors/remote";
import { alone } from "../lib/lock";
import { zernioAttachments, zernioShareMeta } from "../connectors/zernio";
import { telegramAvatarPath, unipileMessageToEvent } from "../connectors/unipile";
import type { ContactInfo, MessageEvent } from "../connectors/types";
import { pick, str, toDate } from "../connectors/util";
import { aliasConversation, applyAdToDeal, applyEvent, isAdInquiry, resolveIdentity } from "./ingest";
import { createDeal, findOpenDeal, hasEarlierDeals, tagDeal } from "./deals";
import { SYSTEM } from "./audit";
import { fixFirstContact } from "./firstContact";
import { detectMailing } from "./mailing";
import { STAGE } from "./refs";
import { loadState, saveState } from "./syncState";
import { adForShare } from "./adMatch";
import { ctaReferral } from "./cta";
import { classifyAd, isAdReferral, recordTouchpoint, tagForInquiry, type InquiryType, type Referral } from "./touchpoints";

/**
 * Вантажимо все, що віддає посередник (записи 57-58: без відбору, чистимо потім).
 * Instagram через Zernio віддає до 500 останніх повідомлень на розмову; ліміт нижче - лише запобіжник від нескінченного циклу.
 */
const MAX_PER_CHAT = 200_000;
/** Угода з минулої переписки створюється, лише якщо остання розмова була нещодавно */
const RECENT_MS = 14 * 86400_000;

type Account = typeof schema.channelAccounts.$inferSelect;
type Conv = typeof schema.conversations.$inferSelect;

/** Повідомлення зі списку Zernio (GET /inbox/conversations/{id}/messages) → внутрішній формат */
export function zernioHistoryMessage(account: Account, convExt: string, m: any, contact: ContactInfo | null): MessageEvent | null {
  const id = str(pick(m, "id"));
  if (!id) return null;
  const out = String(pick(m, "direction") ?? "").toLowerCase().startsWith("out");
  const sentVia = str(pick(m, "sentVia"));
  return {
    provider: "zernio", platform: account.platform, accountExternalId: account.externalId, accountName: account.name,
    kind: "message", conversationExternalId: convExt, conversationKind: "direct", history: true,
    contact: out ? contact : contact ?? (str(pick(m, "senderId")) ? { externalUserId: String(pick(m, "senderId")), displayName: str(pick(m, "senderName")) } : null),
    message: {
      externalId: id, direction: out ? "out" : "in",
      senderType: !out ? "client" : sentVia === "api" ? "user" : sentVia && sentVia !== "human" ? "automation" : "native_app",
      text: str(pick(m, "message", "text")), sentAt: toDate(pick(m, "sentAt", "createdAt")),
      attachments: zernioAttachments({ ...m, platformMessageId: id }, convExt, account.externalId),
      replyToExternalId: str(pick(m, "metadata.quotedMessageId")),
      meta: { ...(zernioShareMeta(m) ?? {}), platformMessageId: id, ...(pick(m, "isDeleted") === true ? { deleted: true } : {}) },
    },
  };
}

async function ingestHistory(ev: MessageEvent) {
  return db.transaction((tx) => applyEvent(tx, ev));
}

/** Догрузка однієї розмови */
export async function backfillConversation(conv: Conv, account: Account) {
  const incremental = conv.historyAttempts < 0;
  let referral: Referral | null = null;
  let count = 0;
  if (account.provider === "zernio") {
    const card = await remote.zernioCard(conv.externalId, account.externalId).catch((e) => { console.error("Zernio: картка розмови", (e as Error).message); return null; });
    referral = card?.referral ?? null;
    let contact: ContactInfo | null = null;
    if (conv.identityId) {
      const idn = await db.query.channelIdentities.findFirst({ where: eq(schema.channelIdentities.id, conv.identityId) });
      if (idn) contact = { externalUserId: idn.externalUserId };
    } else if (card?.id) {
      contact = {
        externalUserId: card.id, username: card.username ?? (card.name?.startsWith("@") ? card.name.slice(1) : null),
        displayName: card.name && !card.name.startsWith("@") ? card.name : null, avatarUrl: card.picture,
        phone: account.platform === "whatsapp" ? card.id : null,
      };
    }
    let cursor: string | null = null;
    do {
      const page = await remote.zernioMessages(conv.externalId, account.externalId, cursor);
      let fresh = 0;
      for (const m of page.items) {
        const ev = zernioHistoryMessage(account, conv.externalId, m, contact);
        if (ev) { const r = await ingestHistory(ev); count++; if (r.status === "done") fresh++; }
      }
      cursor = page.next;
      if (incremental && fresh === 0) break;
    } while (cursor && count < MAX_PER_CHAT);
  } else if (account.provider === "unipile") {
    let cursor: string | null = null;
    do {
      const page = await remote.unipileMessages(account.externalId, conv.externalId, cursor);
      let fresh = 0;
      for (const m of page.items) {
        const ev = unipileMessageToEvent(account.externalId, account.name, m, { history: true });
        if (ev) { const r = await ingestHistory(ev); count++; if (r.status === "done") fresh++; }
      }
      cursor = page.items.length ? page.next : null;
      if (incremental && fresh === 0) break;
    } while (cursor && count < MAX_PER_CHAT);
  }
  // Псевдонім чату (запис 128): повідомлення лягли в основну розмову - угоду й рекламу перевіряємо по ній
  if (conv.mergedIntoId) await db.update(schema.conversations).set({ historySyncedAt: new Date(), historyAttempts: 0 }).where(eq(schema.conversations.id, conv.id));
  await db.transaction((tx) => afterHistory(tx, conv.mergedIntoId ?? conv.id, account, referral));
  if (conv.clientId) await fixFirstContact(db, conv.clientId);
  return count;
}

/**
 * Після догрузки: виправити тип угоди за справжнім першим повідомленням і рекламою;
 * для розмови лише з минулого (повне завантаження історії) - створити угоду, якщо переписка свіжа і угод у клієнта ще не було.
 */
export async function afterHistory(ex: Executor, convId: string, account: Account, referral: Referral | null) {
  const conv = await ex.query.conversations.findFirst({ where: eq(schema.conversations.id, convId) });
  if (!conv) return;
  await ex.update(schema.conversations).set({ historySyncedAt: new Date(), historyAttempts: 0 }).where(eq(schema.conversations.id, convId));
  if (conv.kind !== "direct" || !conv.clientId) return;
  const clientId = conv.clientId;
  const client = await ex.query.clients.findFirst({ where: eq(schema.clients.id, clientId), columns: { excludedAt: true } });
  if (client?.excludedAt) return;
  const first = await ex.query.messages.findFirst({
    where: and(eq(schema.messages.conversationId, convId), sql`${schema.messages.senderType} <> 'automation'`), orderBy: asc(schema.messages.sentAt),
  });
  let ad = referral && isAdReferral(referral) ? referral : null;
  // Перші повідомлення клієнта - пересланий рекламний пост? (запис 44)
  if (!ad) {
    const shares = await ex.select({ meta: schema.messages.meta }).from(schema.messages)
      .where(and(eq(schema.messages.conversationId, convId), eq(schema.messages.direction, "in"), sql`${schema.messages.meta}->>'share' is not null`))
      .orderBy(asc(schema.messages.sentAt)).limit(3);
    for (const r of shares) { ad = await adForShare(ex, r.meta); if (ad) break; }
  }
  // Перші повідомлення клієнта - заготовлений текст кнопки реклами? (записи 83-84)
  if (!ad) {
    const firstIn = await ex.select({ text: schema.messages.text, sentAt: schema.messages.sentAt }).from(schema.messages)
      .where(and(eq(schema.messages.conversationId, convId), eq(schema.messages.direction, "in"))).orderBy(asc(schema.messages.sentAt)).limit(2);
    for (const r of firstIn) { ad = await ctaReferral(ex, clientId, r.text, r.sentAt); if (ad) break; }
  }
  const open = await findOpenDeal(ex, clientId);
  if (open) {
    // «Менеджер написав першим», хоча клієнт писав раніше - це вхідне звернення
    if (open.inquiryType === "outbound" && first?.direction === "in" && first.sentAt <= open.createdAt) {
      const repeat = await hasEarlierDeals(ex, clientId, open.id);
      const type: InquiryType = repeat ? "repeat" : "organic";
      await ex.update(schema.deals).set({ inquiryType: type }).where(eq(schema.deals.id, open.id));
      await ex.update(schema.touchpoints).set({ inquiryType: type, occurredAt: first.sentAt }).where(and(eq(schema.touchpoints.dealId, open.id), eq(schema.touchpoints.inquiryType, "outbound")));
      const t = await ex.query.tags.findFirst({ where: eq(schema.tags.code, "outbound") });
      if (t) await ex.delete(schema.dealTags).where(and(eq(schema.dealTags.dealId, open.id), eq(schema.dealTags.tagId, t.id)));
      await tagDeal(ex, open.id, tagForInquiry(type));
      open.inquiryType = type;
    }
    if (ad) await applyAdToDeal(ex, open.id, clientId, account.id, ad, first?.sentAt ?? open.createdAt, 30 * 86400_000);
    return;
  }
  // Розмова лише з минулого: угода, якщо в клієнта не було угод. Telegram - без обмеження давності (запис 61),
  // Instagram/Facebook/WhatsApp - лише свіжа переписка
  const last = conv.lastMessageAt;
  if (!first || !last) return;
  if (account.provider !== "unipile" && Date.now() - last.getTime() > RECENT_MS) return;
  // Були угоди (закриті, з Kommo чи таблиці): нова угода, якщо після закриття останньої переписка відновилась - свіжа (запис 89)
  let since: Date | null = null;
  let repeat = false;
  if (await hasEarlierDeals(ex, clientId)) {
    if (Date.now() - last.getTime() > RECENT_MS) return;
    const [lastDeal] = await ex.execute(sql`select max(coalesce(closed_at, last_activity_at, created_at)) as at, bool_or(status = 'won' or advance_paid_at is not null) as won
      from deals where client_id = ${clientId} and deleted_at is null`) as unknown as { at: string | null; won: boolean | null }[];
    since = lastDeal?.at ? new Date(lastDeal.at) : null;
    repeat = !!lastDeal?.won;
    if (since && last.getTime() <= since.getTime() + 60_000) return;
  }
  const firstNew = since ? await ex.query.messages.findFirst({
    where: and(eq(schema.messages.conversationId, convId), sql`${schema.messages.senderType} <> 'automation'`, sql`${schema.messages.sentAt} > ${since.toISOString()}::timestamptz`),
    orderBy: asc(schema.messages.sentAt),
  }) : first;
  if (!firstNew) return;
  const anyOut = await ex.query.messages.findFirst({ where: and(eq(schema.messages.conversationId, convId), eq(schema.messages.direction, "out"), sql`${schema.messages.senderType} <> 'automation'`,
    ...(since ? [sql`${schema.messages.sentAt} > ${since.toISOString()}::timestamptz`] : [])) });
  let inquiryType: InquiryType = firstNew.direction === "in" ? (repeat ? "repeat" : "organic") : "outbound";
  const mailing = inquiryType === "outbound" && await detectMailing(ex, { clientId, text: firstNew.text, at: firstNew.sentAt });
  let tp;
  if (ad && firstNew.direction === "in" && !since) {
    const cls = await classifyAd(ex, ad);
    inquiryType = cls.inquiryType;
    tp = await recordTouchpoint(ex, { ...cls, clientId, occurredAt: firstNew.sentAt, channelAccountId: account.id, inquiryType, referral: ad });
  } else {
    tp = await recordTouchpoint(ex, { clientId, occurredAt: firstNew.sentAt, channelAccountId: account.id, inquiryType, referral: null });
  }
  const { deal } = await createDeal(ex, SYSTEM, {
    clientId, inquiryType, isRepeat: repeat, at: firstNew.sentAt, touchpointId: tp.id, directionId: tp.directionId,
    stageCode: anyOut ? STAGE.inWork : STAGE.newInquiry,
    // Відповідальний - менеджер, чий це акаунт (Telegram менеджера), якщо задано на «Інтеграціях»
    responsibleUserId: account.ownerUserId ?? null,
  });
  await ex.update(schema.touchpoints).set({ dealId: deal.id }).where(eq(schema.touchpoints.id, tp.id));
  await ex.update(schema.deals).set({ lastActivityAt: last, ...(anyOut ? { firstResponseAt: anyOut.sentAt } : {}) }).where(eq(schema.deals.id, deal.id));
  if (isAdInquiry(inquiryType) || inquiryType === "organic" || inquiryType === "outbound") await tagDeal(ex, deal.id, tagForInquiry(inquiryType));
  if (mailing) { await tagDeal(ex, deal.id, "mailing"); await fixFirstContact(ex, clientId); }
}

/** Фонова догрузка нових розмов: невеликими порціями, свіжі - першими */
export async function runHistoryBackfill(limit = 3) {
  const rows = await db.select({ c: schema.conversations, a: schema.channelAccounts }).from(schema.conversations)
    .innerJoin(schema.channelAccounts, eq(schema.channelAccounts.id, schema.conversations.channelAccountId))
    .where(and(isNull(schema.conversations.historySyncedAt), lt(schema.conversations.historyAttempts, 5), eq(schema.conversations.isChannel, false),
      sql`${schema.channelAccounts.provider} in ('zernio','unipile')`,
      sql`${schema.conversations.externalId} not like 'comments:%'`, sql`${schema.conversations.kind} <> 'group'`,
      lt(schema.conversations.createdAt, new Date(Date.now() - 15_000))))
    .orderBy(desc(sql`coalesce(${schema.conversations.lastMessageAt}, ${schema.conversations.createdAt})`)).limit(limit);
  let n = 0;
  for (const { c, a } of rows) {
    try {
      await backfillConversation(c, a);
      n++;
    } catch (e) {
      console.error("Догрузка історії:", c.id, (e as Error).message);
      const attempts = c.historyAttempts + 1;
      await db.update(schema.conversations).set({ historyAttempts: attempts, ...(attempts >= 5 ? { historySyncedAt: new Date() } : {}) })
        .where(eq(schema.conversations.id, c.id));
    }
  }
  return n;
}

/**
 * Розмова зі списку чатів посередника (без повідомлень - їх догрузить runHistoryBackfill).
 * false - не чат для CRM (канал, група); known - нового немає; fresh - чат новий або в посередника є новіші повідомлення.
 */
async function conversationFromList(account: Account, item: any): Promise<false | "known" | "fresh"> {
  const ext = str(pick(item, "id"));
  if (!ext) return false;
  let kind: "direct" | "group";
  let title: string | null = null;
  let contact: ContactInfo | null = null;
  if (account.provider === "unipile") {
    // Telegram-канали не завантажуємо (запис 61); групи (у т.ч. групи заїздів) - так
    if (item.is_channel || item.type === "channel") {
      await db.update(schema.conversations).set({ isChannel: true, historySyncedAt: new Date() })
        .where(and(eq(schema.conversations.channelAccountId, account.id), eq(schema.conversations.externalId, ext)));
      return false;
    }
    kind = item.is_group || item.type === "group" ? "group" : "direct";
    // Групи прибрано з CRM (запис 96) - не завантажуємо
    if (kind === "group") return false;
    title = str(item.name);
    const uid = str(pick(item, "user_id", "attendee_provider_id"));
    if (kind === "direct" && uid) contact = { externalUserId: uid, displayName: title, avatarUrl: telegramAvatarPath(account.externalId, uid) };
  } else {
    kind = item.isGroup ? "group" : "direct";
    if (kind === "group") return false;
    const pid = str(pick(item, "participantId"));
    const name = str(pick(item, "participantName"));
    if (pid && kind === "direct") contact = { externalUserId: pid, displayName: name && !name.startsWith("@") ? name : null, username: name?.startsWith("@") ? name.slice(1) : null, avatarUrl: str(pick(item, "participantPicture")), phone: account.platform === "whatsapp" ? pid : null };
  }
  const lastAt = str(pick(item, "last_message_timestamp", "updatedTime", "updatedAt"));
  return db.transaction(async (tx) => {
    const exists = await tx.query.conversations.findFirst({ where: and(eq(schema.conversations.channelAccountId, account.id), eq(schema.conversations.externalId, ext)) });
    if (exists) {
      // Постійна досинхронізація (запис 61): у посередника є новіші повідомлення, ніж у CRM (вебхук міг пропустити) - догрузити
      const at = lastAt ? toDate(lastAt) : null;
      // Псевдонім чату сам повідомлень не має - порівнюємо з основною розмовою
      const [main] = exists.mergedIntoId ? await tx.select({ at: schema.conversations.lastMessageAt }).from(schema.conversations).where(eq(schema.conversations.id, exists.mergedIntoId)) : [];
      const known = main ? main.at : exists.lastMessageAt;
      const newer = !!at && !!exists.historySyncedAt && (!known || at.getTime() - known.getTime() > 60_000);
      // Чат уже догружали після цього повідомлення, а в CRM його немає: це службовий запис чи видалене - щоразу по колу не тягнемо (запис 153)
      const looked = !!at && !!exists.historySyncedAt && exists.historyAttempts <= 0 && exists.historySyncedAt.getTime() - at.getTime() > 10 * 60_000;
      if (newer && !looked) {
        // historyAttempts = -1 - «лише нове»: догрузка зупиниться на першій сторінці без нових повідомлень
        await tx.update(schema.conversations).set({ historySyncedAt: null, historyAttempts: -1 }).where(eq(schema.conversations.id, exists.id));
        return "fresh";
      }
      return "known";
    }
    let identityId: string | null = null;
    let clientId: string | null = null;
    if (contact) {
      const r = await resolveIdentity(tx, account, contact, lastAt ? toDate(lastAt) : new Date());
      identityId = r.identity.id; clientId = r.clientId;
    }
    if (kind === "direct" && await aliasConversation(tx, account.id, ext, identityId)) {
      // Чат уже є під іншим ID: догружаємо лише нове
      await tx.update(schema.conversations).set({ historySyncedAt: null, historyAttempts: -1 })
        .where(and(eq(schema.conversations.channelAccountId, account.id), eq(schema.conversations.externalId, ext)));
      return "fresh";
    }
    await tx.insert(schema.conversations).values({
      channelAccountId: account.id, externalId: ext, kind, identityId, clientId, title: null,
    }).onConflictDoNothing();
    return "fresh";
  });
}

export async function startAccountSync(channelAccountId: string, userId: string | null) {
  const running = await db.query.syncJobs.findFirst({
    where: and(eq(schema.syncJobs.channelAccountId, channelAccountId), or(eq(schema.syncJobs.status, "queued"), eq(schema.syncJobs.status, "running"))),
  });
  if (running) return running;
  const [job] = await db.insert(schema.syncJobs).values({ channelAccountId, startedByUserId: userId }).returning();
  return job!;
}

/** Одна сторінка списку чатів за виклик - щоб не перевантажувати посередника */
export async function runSyncJobs() {
  const job = await db.query.syncJobs.findFirst({
    where: or(eq(schema.syncJobs.status, "queued"), eq(schema.syncJobs.status, "running")), orderBy: asc(schema.syncJobs.createdAt),
  });
  if (!job) return 0;
  const account = await db.query.channelAccounts.findFirst({ where: eq(schema.channelAccounts.id, job.channelAccountId) });
  if (!account) { await db.update(schema.syncJobs).set({ status: "failed", error: "Акаунт не знайдено", finishedAt: new Date() }).where(eq(schema.syncJobs.id, job.id)); return 0; }
  try {
    const page = account.provider === "unipile"
      ? await remote.unipileChats(account.externalId, job.cursor)
      : await remote.zernioConversations(account.externalId, job.cursor);
    let found = 0;
    for (const item of page.items) if (await conversationFromList(account, item)) found++;
    const done = !page.next || page.items.length === 0;
    await db.update(schema.syncJobs).set({
      status: done ? "done" : "running", cursor: page.next, chatsFound: job.chatsFound + found, ...(done ? { finishedAt: new Date() } : {}),
    }).where(eq(schema.syncJobs.id, job.id));
    return 1;
  } catch (e) {
    await db.update(schema.syncJobs).set({ status: "failed", error: (e as Error).message.slice(0, 500), finishedAt: new Date() }).where(eq(schema.syncJobs.id, job.id));
    return 0;
  }
}

/** Прогрес для сторінки «Інтеграції» */
export async function syncStatus() {
  const jobs = await db.select().from(schema.syncJobs).orderBy(desc(schema.syncJobs.createdAt)).limit(50);
  const counts = await db.execute(sql`select channel_account_id as id, count(*)::int as total,
    count(*) filter (where history_synced_at is not null)::int as synced from conversations group by channel_account_id`);
  return { jobs, counts: counts as unknown as { id: string; total: number; synced: number }[] };
}

/**
 * Свіжі чати кожні кілька хвилин (запис 89): перша сторінка списку чатів кожного акаунта. Новий чат, який менеджер почав
 * з телефону, зʼявляється в CRM, навіть якщо посередник не надіслав подію, - далі догрузка створить угоду.
 */
export async function runRecentChats() {
  return (await recentChats(["zernio", "unipile"])).found;
}

/** Те саме для вибраних посередників; errors - акаунти, які не відповіли */
export const recentChats = (providers: ("zernio" | "unipile")[]) => alone("recent_chats", async () => {
  const accounts = (await db.select().from(schema.channelAccounts).where(eq(schema.channelAccounts.isActive, true))).filter((a) => (providers as string[]).includes(a.provider));
  let found = 0;
  const errors: string[] = [];
  for (const a of accounts) {
    try {
      const page = a.provider === "unipile" ? await remote.unipileChats(a.externalId, null) : await remote.zernioConversations(a.externalId, null);
      for (const item of page.items.slice(0, 50)) if (await conversationFromList(a, item) === "fresh") found++;
    } catch (e) {
      errors.push(`${a.name ?? a.platform}: ${(e as Error).message.slice(0, 120)}`);
      console.error("Свіжі чати:", a.name, (e as Error).message);
    }
  }
  if (!errors.length && accounts.length) await saveState(db, "recent_chats", { ...(await loadState<Record<string, number>>(db, "recent_chats")), ...Object.fromEntries(providers.map((p) => [p, Date.now()])) });
  return { found, accounts: accounts.length, errors };
});

/** Скільки розмов цих посередників ще чекають на догрузку */
export async function pendingChats(providers: ("zernio" | "unipile")[]) {
  const [r] = await db.execute(sql`select count(*)::int as n from conversations c join channel_accounts a on a.id = c.channel_account_id
    where c.history_synced_at is null and c.history_attempts < 5 and not c.is_channel and c.kind <> 'group' and c.external_id not like 'comments:%'
      and a.provider::text in (${sql.join(providers.map((p) => sql`${p}`), sql`, `)})`) as unknown as { n: number }[];
  return r?.n ?? 0;
}
