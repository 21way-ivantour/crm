/**
 * Схема бази даних CRM (етап 1: CRM без ERP-частини броней і платежів).
 * Усі суми - в EUR. Усі дати - timestamptz (UTC), показ у часовому поясі користувача.
 */
import {
  doublePrecision,
  pgTable, uuid, text, timestamp, boolean, integer, jsonb, numeric, date,
  bigserial, primaryKey, index, uniqueIndex, pgEnum,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

const id = () => uuid("id").primaryKey().defaultRandom();
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();
const ts = (name: string) => timestamp(name, { withTimezone: true });

// ---------- Довідники значень ----------
export const platformEnum = pgEnum("platform", [
  "instagram", "messenger", "whatsapp", "telegram", "email", "site", "lead_form", "phone", "manual",
]);
export const providerEnum = pgEnum("provider", [
  "zernio", "unipile", "chatplace", "tilda", "meta_leads", "gmail", "ringostat", "kommo_import", "manual",
]);
export const directionEnum = pgEnum("msg_direction", ["in", "out"]);
export const senderTypeEnum = pgEnum("sender_type", ["client", "user", "native_app", "automation", "system"]);
export const stageKindEnum = pgEnum("stage_kind", ["open", "won", "lost"]);
export const dealStatusEnum = pgEnum("deal_status", ["open", "won", "lost"]);
export const inquiryTypeEnum = pgEnum("inquiry_type", [
  "ad_cold", "ad_retarget", "ad_lookalike", "ad_other", "subscription", "organic",
  "repeat", "site", "lead_form", "call", "referral", "b2b", "comment", "outbound", "threads",
]);
export const taskStatusEnum = pgEnum("task_status", ["open", "done", "cancelled"]);
export const eventStatusEnum = pgEnum("event_status", ["pending", "done", "error", "ignored"]);

// ---------- Користувачі, ролі, сесії ----------
export const roles = pgTable("roles", {
  id: id(),
  code: text("code").notNull().unique(),
  name: text("name").notNull(),
  /** Набір прав ролі, див. src/lib/permissions.ts */
  permissions: jsonb("permissions").notNull(),
  isSystem: boolean("is_system").notNull().default(false),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const users = pgTable("users", {
  id: id(),
  login: text("login").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  fullName: text("full_name").notNull(),
  phone: text("phone"),
  telegram: text("telegram"),
  roleId: uuid("role_id").notNull().references(() => roles.id),
  /** Індивідуальні права поверх ролі (тільки змінені ключі) */
  permissionsOverride: jsonb("permissions_override"),
  isActive: boolean("is_active").notNull().default(true),
  mustChangePassword: boolean("must_change_password").notNull().default(true),
  failedAttempts: integer("failed_attempts").notNull().default(0),
  lockedUntil: ts("locked_until"),
  lastLoginAt: ts("last_login_at"),
  /** Аватарка працівника (запис 116): файл у сховищі CRM, завантажує адміністратор */
  avatarKey: text("avatar_key"),
  avatarMime: text("avatar_mime"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** Журнал входів (запис 116): кожна спроба входу - вдала, невдала, заблокована */
export const loginEvents = pgTable("login_events", {
  id: id(),
  userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
  login: text("login").notNull(),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  /** ok / bad_password / locked_now / locked / blocked / unknown_login / ip_blocked / logout */
  result: text("result").notNull(),
  ip: text("ip"),
  userAgent: text("user_agent"),
}, (t) => [index("login_events_user_idx").on(t.userId, t.at), index("login_events_at_idx").on(t.at)]);

export const sessions = pgTable("sessions", {
  /** sha256 від токена; сам токен лише в cookie користувача */
  tokenHash: text("token_hash").primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  createdAt: createdAt(),
  expiresAt: ts("expires_at").notNull(),
  lastSeenAt: ts("last_seen_at").notNull().defaultNow(),
  ip: text("ip"),
  userAgent: text("user_agent"),
}, (t) => [index("sessions_user_idx").on(t.userId)]);

// ---------- Канали (наші акаунти) ----------
export const channelAccounts = pgTable("channel_accounts", {
  id: id(),
  provider: providerEnum("provider").notNull(),
  platform: platformEnum("platform").notNull(),
  /** ID акаунта в посередника (Zernio accountId, Unipile account_id тощо) */
  externalId: text("external_id").notNull(),
  name: text("name").notNull(),
  isActive: boolean("is_active").notNull().default(true),
  lastEventAt: ts("last_event_at"),
  settings: jsonb("settings").notNull().default({}),
  /** Менеджер-власник особистого акаунта (Telegram): ним підписуються повідомлення, написані з телефону */
  ownerUserId: uuid("owner_user_id").references(() => users.id),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("channel_accounts_ext_uq").on(t.provider, t.externalId)]);

// ---------- Клієнти ----------
export const clients = pgTable("clients", {
  id: id(),
  displayName: text("display_name").notNull(),
  firstName: text("first_name"),
  lastName: text("last_name"),
  birthDate: date("birth_date"),
  primaryPhone: text("primary_phone"),
  primaryEmail: text("primary_email"),
  notes: text("notes"),
  responsibleUserId: uuid("responsible_user_id").references(() => users.id),
  /** Якщо клієнта об'єднано з іншим - посилання на головну картку */
  mergedIntoId: uuid("merged_into_id"),
  customFields: jsonb("custom_fields").notNull().default({}),
  firstTouchAt: ts("first_touch_at"),
  lastActivityAt: ts("last_activity_at"),
  /** «Поза воронкою»: особисте листування або партнери. Не створюються угоди, не рахується в аналітиці */
  excludedAt: ts("excluded_at"),
  excludedByUserId: uuid("excluded_by_user_id"),
  excludedReason: text("excluded_reason"),
  /** Клієнт = той, хто заплатив аванс (запис 33). До цього людина живе лише як угода (лід) */
  customerSince: ts("customer_since"),
  avatarUrl: text("avatar_url"),
  /** Дата закінчення паспорта у відкритому вигляді - тільки для нагадувань (сам паспорт зашифрований) */
  passportValidUntil: date("passport_valid_until"),
  /** Країна проживання (запис 97): за кодом телефону автоматично, менеджер може змінити */
  country: text("country"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  deletedAt: ts("deleted_at"),
}, (t) => [
  index("clients_last_activity_idx").on(t.lastActivityAt),
  index("clients_phone_idx").on(t.primaryPhone),
  index("clients_name_trgm_idx").using("gin", sql`${t.displayName} gin_trgm_ops`),
]);

/** Телефони та email клієнта (нормалізовані), для склейки */
export const clientContacts = pgTable("client_contacts", {
  id: id(),
  clientId: uuid("client_id").notNull().references(() => clients.id),
  kind: text("kind").$type<"phone" | "email">().notNull(),
  value: text("value").notNull(),
  /** profile - з профілю месенджера/форми; text - знайдено в тексті переписки; manual - вніс менеджер */
  origin: text("origin").$type<"profile" | "text" | "manual" | "import">().notNull(),
  createdAt: createdAt(),
}, (t) => [
  uniqueIndex("client_contacts_uq").on(t.clientId, t.kind, t.value),
  index("client_contacts_value_idx").on(t.kind, t.value),
]);

/** Акаунт людини в конкретному нашому каналі (IGSID, PSID, Telegram user id, номер WhatsApp) */
export const channelIdentities = pgTable("channel_identities", {
  id: id(),
  clientId: uuid("client_id").notNull().references(() => clients.id),
  channelAccountId: uuid("channel_account_id").notNull().references(() => channelAccounts.id),
  externalUserId: text("external_user_id").notNull(),
  /** true, якщо externalUserId тимчасовий (наприклад, з ChatPlace до першого повідомлення) */
  isProvisional: boolean("is_provisional").notNull().default(false),
  username: text("username"),
  /** Архів Instagram: назва папки розмови - транслітероване імʼя, а не нік. Для пошуку збігів, на екрані не показуємо (запис 129) */
  folderName: text("folder_name"),
  displayName: text("display_name"),
  phone: text("phone"),
  avatarUrl: text("avatar_url"),
  /** Коли профіль (імʼя, нік, аватарку) востаннє підтягнуто з посередника */
  profileFetchedAt: ts("profile_fetched_at"),
  createdAt: createdAt(),
}, (t) => [
  uniqueIndex("identities_uq").on(t.channelAccountId, t.externalUserId),
  index("identities_client_idx").on(t.clientId),
  index("identities_username_idx").on(t.channelAccountId, t.username),
]);

export const clientMerges = pgTable("client_merges", {
  id: id(),
  primaryClientId: uuid("primary_client_id").notNull().references(() => clients.id),
  mergedClientId: uuid("merged_client_id").notNull().references(() => clients.id),
  reason: text("reason").notNull(),
  byUserId: uuid("by_user_id").references(() => users.id),
  /** Що саме перенесено - для скасування */
  snapshot: jsonb("snapshot").notNull(),
  createdAt: createdAt(),
  undoneAt: ts("undone_at"),
}, (t) => [index("client_merges_primary_idx").on(t.primaryClientId), index("client_merges_merged_idx").on(t.mergedClientId)]);

export const duplicateSuggestions = pgTable("duplicate_suggestions", {
  id: id(),
  clientA: uuid("client_a").notNull().references(() => clients.id),
  clientB: uuid("client_b").notNull().references(() => clients.id),
  reason: text("reason").notNull(),
  // stale - підказка CRM, яка більше не підтверджується; зʼявиться знову, якщо підтвердиться
  status: text("status").$type<"open" | "merged" | "dismissed" | "stale">().notNull().default("open"),
  createdAt: createdAt(),
}, (t) => [uniqueIndex("dup_pair_uq").on(t.clientA, t.clientB)]);

// ---------- Діалоги та повідомлення ----------
export const conversations = pgTable("conversations", {
  id: id(),
  channelAccountId: uuid("channel_account_id").notNull().references(() => channelAccounts.id),
  externalId: text("external_id").notNull(),
  kind: text("kind").$type<"direct" | "group">().notNull(),
  identityId: uuid("identity_id").references(() => channelIdentities.id),
  /** null для груп і непривʼязаних діалогів */
  clientId: uuid("client_id").references(() => clients.id),
  title: text("title"),
  assignedUserId: uuid("assigned_user_id").references(() => users.id),
  lastMessageAt: ts("last_message_at"),
  lastInboundAt: ts("last_inbound_at"),
  lastOutboundAt: ts("last_outbound_at"),
  unreadCount: integer("unread_count").notNull().default(0),
  /** Коли догружено прошлу переписку і перевірено рекламне джерело у посередника (записи 39-41) */
  historySyncedAt: ts("history_synced_at"),
  historyAttempts: integer("history_attempts").notNull().default(0),
  /** Telegram-канал (не група): не завантажуємо і не показуємо - запис 61 */
  isChannel: boolean("is_channel").notNull().default(false),
  /** Дубль тієї самої переписки (архів Instagram і Zernio, два записи одного чату): повідомлення перенесено в цю розмову (запис 80-81) */
  mergedIntoId: uuid("merged_into_id"),
  /** Була злита з цією розмовою, поки картка двох людей була спільною: свої повідомлення забирає звідти, коли їх знову віддасть джерело (запис 144) */
  unfoldedFromId: uuid("unfolded_from_id"),
  createdAt: createdAt(),
}, (t) => [
  uniqueIndex("conversations_ext_uq").on(t.channelAccountId, t.externalId),
  index("conversations_client_idx").on(t.clientId),
  index("conversations_last_msg_idx").on(t.lastMessageAt),
]);

export const messages = pgTable("messages", {
  id: id(),
  conversationId: uuid("conversation_id").notNull().references(() => conversations.id),
  clientId: uuid("client_id").references(() => clients.id),
  externalId: text("external_id").notNull(),
  direction: directionEnum("direction").notNull(),
  senderType: senderTypeEnum("sender_type").notNull(),
  senderUserId: uuid("sender_user_id").references(() => users.id),
  /** Для груп: хто написав (ім'я/ID учасника) */
  senderExternalId: text("sender_external_id"),
  senderName: text("sender_name"),
  text: text("text"),
  sentAt: ts("sent_at").notNull(),
  editedAt: ts("edited_at"),
  deletedAt: ts("deleted_at"),
  source: providerEnum("source").notNull(),
  replyToExternalId: text("reply_to_external_id"),
  /** Коментарі: пост, оголошення, відповіді (запис 36) */
  meta: jsonb("meta"),
  createdAt: createdAt(),
}, (t) => [
  uniqueIndex("messages_ext_uq").on(t.conversationId, t.externalId),
  index("messages_conv_time_idx").on(t.conversationId, t.sentAt),
  index("messages_client_time_idx").on(t.clientId, t.sentAt),
  index("messages_sent_idx").on(t.sentAt),
  index("messages_created_idx").on(t.createdAt),
]);

export const attachments = pgTable("attachments", {
  id: id(),
  messageId: uuid("message_id").references(() => messages.id),
  clientId: uuid("client_id").references(() => clients.id),
  kind: text("kind").$type<"image" | "video" | "audio" | "file" | "sticker" | "other">().notNull(),
  originalUrl: text("original_url"),
  storageKey: text("storage_key"),
  mime: text("mime"),
  sizeBytes: integer("size_bytes"),
  fileName: text("file_name"),
  /** remote - файл лишається у посередника, CRM показує його на льоту і не зберігає (запис 37) */
  status: text("status").$type<"pending" | "stored" | "failed" | "remote">().notNull().default("pending"),
  /** Тип документа клієнта: passport, visa, insurance, ticket, contract, payment_proof ... */
  docType: text("doc_type"),
  isSensitive: boolean("is_sensitive").notNull().default(false),
  validUntil: date("valid_until"),
  downloadAttempts: integer("download_attempts").notNull().default(0),
  createdAt: createdAt(),
}, (t) => [index("attachments_status_idx").on(t.status), index("attachments_client_idx").on(t.clientId), index("attachments_message_idx").on(t.messageId)]);

/** Черга вихідних повідомлень із CRM (захист від подвійного натискання - idempotency_key) */
export const outboundMessages = pgTable("outbound_messages", {
  id: id(),
  conversationId: uuid("conversation_id").notNull().references(() => conversations.id),
  userId: uuid("user_id").references(() => users.id),
  idempotencyKey: text("idempotency_key").notNull().unique(),
  text: text("text"),
  attachments: jsonb("attachments").notNull().default([]),
  /** Відповідь на вибране повідомлення: його ID у месенджері (запис 151) */
  replyToExternalId: text("reply_to_external_id"),
  status: text("status").$type<"queued" | "sent" | "failed">().notNull().default("queued"),
  externalId: text("external_id"),
  error: text("error"),
  createdAt: createdAt(),
  sentAt: ts("sent_at"),
}, (t) => [index("outbound_status_idx").on(t.status)]);

/** Усі вхідні події від посередників - зберігаються «як є» до обробки */
export const inboundEvents = pgTable("inbound_events", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  provider: providerEnum("provider").notNull(),
  eventType: text("event_type").notNull(),
  externalEventId: text("external_event_id").notNull(),
  payload: jsonb("payload").notNull(),
  status: eventStatusEnum("status").notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  error: text("error"),
  receivedAt: createdAt(),
  processedAt: ts("processed_at"),
}, (t) => [
  uniqueIndex("inbound_events_uq").on(t.provider, t.externalEventId),
  index("inbound_events_status_idx").on(t.status),
]);

// ---------- Воронки та угоди ----------
export const pipelines = pgTable("pipelines", {
  id: id(),
  code: text("code").notNull().unique(),
  name: text("name").notNull(),
  sort: integer("sort").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
});

export const stages = pgTable("stages", {
  id: id(),
  pipelineId: uuid("pipeline_id").notNull().references(() => pipelines.id),
  code: text("code").notNull(),
  name: text("name").notNull(),
  sort: integer("sort").notNull(),
  kind: stageKindEnum("kind").notNull().default("open"),
  color: text("color"),
  /** Прихований (видалений) етап: зберігається для історії */
  isActive: boolean("is_active").notNull().default(true),
}, (t) => [uniqueIndex("stages_code_uq").on(t.pipelineId, t.code)]);

export const directions = pgTable("directions", {
  id: id(),
  code: text("code").notNull().unique(),
  name: text("name").notNull(),
  /** Варіанти написання в назвах реклами: «Мадейра», «Madeira» */
  aliases: jsonb("aliases").$type<string[]>().notNull().default([]),
  isActive: boolean("is_active").notNull().default(true),
  /** Через скільки днів після кінця туру брати відгук (людина має доїхати додому), запис 35 */
  reviewDelayDays: integer("review_delay_days").notNull().default(3),
});

/** Виїзди - довідник для етапу 1 (ліміт місць і брони - у ERP-етапі) */
export const departures = pgTable("departures", {
  id: id(),
  code: text("code").notNull().unique(),
  directionId: uuid("direction_id").references(() => directions.id),
  title: text("title").notNull(),
  startDate: date("start_date"),
  endDate: date("end_date"),
  seatLimit: integer("seat_limit"),
  priceEur: numeric("price_eur", { precision: 12, scale: 2 }),
  advanceEur: numeric("advance_eur", { precision: 12, scale: 2 }),
  fullPaymentDaysBefore: integer("full_payment_days_before"),
  status: text("status"),
  createdAt: createdAt(),
});

export const deals = pgTable("deals", {
  id: id(),
  clientId: uuid("client_id").notNull().references(() => clients.id),
  pipelineId: uuid("pipeline_id").notNull().references(() => pipelines.id),
  stageId: uuid("stage_id").notNull().references(() => stages.id),
  status: dealStatusEnum("status").notNull().default("open"),
  title: text("title").notNull(),
  responsibleUserId: uuid("responsible_user_id").references(() => users.id),
  amountEur: numeric("amount_eur", { precision: 12, scale: 2 }),
  directionId: uuid("direction_id").references(() => directions.id),
  departureId: uuid("departure_id").references(() => departures.id),
  inquiryType: inquiryTypeEnum("inquiry_type"),
  isRepeat: boolean("is_repeat").notNull().default(false),
  firstTouchpointId: uuid("first_touchpoint_id"),
  lastTouchpointId: uuid("last_touchpoint_id"),
  lastActivityAt: ts("last_activity_at").notNull().defaultNow(),
  unreadCount: integer("unread_count").notNull().default(0),
  firstResponseAt: ts("first_response_at"),
  stageChangedAt: ts("stage_changed_at").notNull().defaultNow(),
  closedAt: ts("closed_at"),
  lostReason: text("lost_reason"),
  customFields: jsonb("custom_fields").notNull().default({}),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  deletedAt: ts("deleted_at"),
  deletedByUserId: uuid("deleted_by_user_id"),
  deleteReason: text("delete_reason"),
  /** Аванс отримано: угода переходить у воронку «Продукт», людина стає клієнтом (записи 33-35) */
  advancePaidAt: ts("advance_paid_at"),
  advanceAmountEur: numeric("advance_amount_eur", { precision: 12, scale: 2 }),
  /** Порядок картки в колонці дошки, який менеджер задав перетягуванням (запис 85); порожньо - зверху за активністю */
  boardPosition: doublePrecision("board_position"),
  /** Коли людина, що замовкла після ціни чи дат, зʼявиться в «Сьогодні» (signals.ts). Наступний крок менеджера - задача (запис 142) */
  remindAt: ts("next_step_at"),
  /** Поля колишнього «Наступного кроку»; не використовуються */
  nextStepText: text("next_step_text"),
  nextStepAuto: boolean("next_step_auto").notNull().default(false),
  /** Скільки людей їде - з переписки або від менеджера */
  peopleCount: integer("people_count"),
  /** Клієнт чекає відповіді з цього часу («Дякую» і смайлики не рахуються); порожньо - не чекає */
  askedAt: ts("asked_at"),
  /** Коли востаннє надіслали ціну або дати (розсилки не рахуються) */
  offeredAt: ts("offered_at"),
  /** Остання репліка в розмові (наша або клієнта, без розсилок) і коли переписку востаннє розібрано */
  talkedAt: ts("talked_at"),
  signalsAt: ts("signals_at"),
}, (t) => [
  index("deals_asked_idx").on(t.askedAt).where(sql`asked_at is not null`),
  index("deals_step_idx").on(t.remindAt).where(sql`next_step_at is not null`),
  index("deals_client_idx").on(t.clientId),
  index("deals_created_idx").on(t.createdAt),
  index("deals_updated_idx").on(t.updatedAt),
  index("deals_board_idx").on(t.pipelineId, t.stageId, t.lastActivityAt),
  // Одна відкрита угода на клієнта в межах воронки
  uniqueIndex("deals_one_open_uq").on(t.clientId, t.pipelineId).where(sql`status = 'open' and deleted_at is null`),
]);

export const dealStageHistory = pgTable("deal_stage_history", {
  id: id(),
  dealId: uuid("deal_id").notNull().references(() => deals.id),
  fromStageId: uuid("from_stage_id").references(() => stages.id),
  toStageId: uuid("to_stage_id").notNull().references(() => stages.id),
  byUserId: uuid("by_user_id").references(() => users.id),
  reason: text("reason").notNull(),
  at: createdAt(),
}, (t) => [index("deal_stage_history_deal_idx").on(t.dealId)]);

// ---------- Джерела звернень (дотики) ----------
export const touchpoints = pgTable("touchpoints", {
  id: id(),
  clientId: uuid("client_id").notNull().references(() => clients.id),
  dealId: uuid("deal_id").references(() => deals.id),
  occurredAt: ts("occurred_at").notNull(),
  channelAccountId: uuid("channel_account_id").references(() => channelAccounts.id),
  inquiryType: inquiryTypeEnum("inquiry_type").notNull(),
  audience: text("audience").$type<"cold" | "retarget" | "lookalike" | "other">(),
  adId: text("ad_id"),
  adTitle: text("ad_title"),
  adSource: text("ad_source"),
  ref: text("ref"),
  ctwaClid: text("ctwa_clid"),
  campaignId: text("campaign_id"),
  campaignName: text("campaign_name"),
  adsetId: text("adset_id"),
  adsetName: text("adset_name"),
  geo: text("geo"),
  directionId: uuid("direction_id").references(() => directions.id),
  utmSource: text("utm_source"),
  utmMedium: text("utm_medium"),
  utmCampaign: text("utm_campaign"),
  utmContent: text("utm_content"),
  utmTerm: text("utm_term"),
  raw: jsonb("raw"),
  createdAt: createdAt(),
}, (t) => [
  index("touchpoints_client_idx").on(t.clientId, t.occurredAt),
  index("touchpoints_ad_idx").on(t.adId),
  index("touchpoints_type_idx").on(t.inquiryType, t.occurredAt),
  index("touchpoints_deal_idx").on(t.dealId),
]);

/** Довідник реклами: ID оголошення → кампанія, група, аудиторія, гео (з Zernio/Meta або вручну) */
export const adCatalog = pgTable("ad_catalog", {
  adId: text("ad_id").primaryKey(),
  adName: text("ad_name"),
  adsetId: text("adset_id"),
  adsetName: text("adset_name"),
  campaignId: text("campaign_id"),
  campaignName: text("campaign_name"),
  audience: text("audience").$type<"cold" | "retarget" | "lookalike" | "other">(),
  geo: text("geo"),
  directionId: uuid("direction_id").references(() => directions.id),
  /** Дані з рекламного кабінету через Zernio (записи 44, 56) */
  platform: text("platform"),
  status: text("status"),
  adAccountId: text("ad_account_id"),
  adAccountName: text("ad_account_name"),
  /** ID медіа в Instagram і поста у Facebook, які крутить оголошення - для звірки пересланого в директ поста */
  igMediaId: text("ig_media_id"),
  objectStoryId: text("object_story_id"),
  permalink: text("permalink"),
  shortcode: text("shortcode"),
  thumbnailUrl: text("thumbnail_url"),
  /** Витрати, покази, кліки за період з кабінету (сирі, для майбутньої наскрізної аналітики - запис 59) */
  metrics: jsonb("metrics"),
  /** ID оголошення в Zernio (для витрат по днях) і валюта рекламного кабінету */
  zernioId: text("zernio_id"),
  currency: text("currency"),
  /** Підключений акаунт Zernio, через який синхронізовано оголошення - для запиту охоплення і частоти за період (запис 111) */
  zernioAccountId: text("zernio_account_id"),
  /** Коли востаннє оновлено витрати по днях */
  dailySyncedAt: ts("daily_synced_at"),
  syncedAt: ts("synced_at"),
  updatedAt: updatedAt(),
}, (t) => [index("ad_catalog_ig_media_idx").on(t.igMediaId), index("ad_catalog_shortcode_idx").on(t.shortcode)]);

/** Витрати оголошення по днях з рекламного кабінету (запис 77) - основа вартості заявки і CAC */
export const adSpendDaily = pgTable("ad_spend_daily", {
  adId: text("ad_id").notNull(),
  day: date("day").notNull(),
  spend: numeric("spend", { precision: 12, scale: 2 }).notNull().default("0"),
  impressions: integer("impressions").notNull().default(0),
  clicks: integer("clicks").notNull().default(0),
  reach: integer("reach").notNull().default(0),
  /** Розпочаті переписки за даними кабінету (дія Meta messaging_conversation_started_7d) - запис 111 */
  conversations: integer("conversations").notNull().default(0),
  updatedAt: updatedAt(),
}, (t) => [primaryKey({ columns: [t.adId, t.day] }), index("ad_spend_day_idx").on(t.day)]);

// ---------- Мітки ----------
export const tags = pgTable("tags", {
  id: id(),
  code: text("code").notNull().unique(),
  name: text("name").notNull(),
  color: text("color"),
  group: text("group"),
  isSystem: boolean("is_system").notNull().default(false),
});

export const clientTags = pgTable("client_tags", {
  clientId: uuid("client_id").notNull().references(() => clients.id),
  tagId: uuid("tag_id").notNull().references(() => tags.id),
  addedByUserId: uuid("added_by_user_id").references(() => users.id),
  addedAt: createdAt(),
}, (t) => [primaryKey({ columns: [t.clientId, t.tagId] })]);

/** Зірочка на людині (запис 147): у кожного менеджера свої обрані */
export const clientStars = pgTable("client_stars", {
  userId: uuid("user_id").notNull().references(() => users.id),
  clientId: uuid("client_id").notNull().references(() => clients.id),
  createdAt: createdAt(),
}, (t) => [primaryKey({ columns: [t.userId, t.clientId] }), index("client_stars_client_idx").on(t.clientId)]);

export const dealTags = pgTable("deal_tags", {
  dealId: uuid("deal_id").notNull().references(() => deals.id),
  tagId: uuid("tag_id").notNull().references(() => tags.id),
  addedByUserId: uuid("added_by_user_id").references(() => users.id),
  addedAt: createdAt(),
}, (t) => [primaryKey({ columns: [t.dealId, t.tagId] })]);

// ---------- Задачі ----------
export const tasks = pgTable("tasks", {
  id: id(),
  title: text("title").notNull(),
  description: text("description"),
  dueAt: ts("due_at"),
  assigneeUserId: uuid("assignee_user_id").references(() => users.id),
  createdByUserId: uuid("created_by_user_id").references(() => users.id),
  clientId: uuid("client_id").references(() => clients.id),
  dealId: uuid("deal_id").references(() => deals.id),
  status: taskStatusEnum("status").notNull().default("open"),
  kind: text("kind").notNull().default("manual"),
  /** Ключ для автоматичних задач, щоб не створювати дублікат */
  autoKey: text("auto_key").unique(),
  completedAt: ts("completed_at"),
  createdAt: createdAt(),
}, (t) => [index("tasks_assignee_idx").on(t.assigneeUserId, t.status, t.dueAt), index("tasks_client_idx").on(t.clientId), index("tasks_deal_idx").on(t.dealId)]);

// ---------- Збережені фільтри ----------
export const savedViews = pgTable("saved_views", {
  id: id(),
  ownerUserId: uuid("owner_user_id").references(() => users.id),
  /** Якщо задано - вид спільний для ролі */
  roleId: uuid("role_id").references(() => roles.id),
  entity: text("entity").notNull(),
  name: text("name").notNull(),
  filters: jsonb("filters").notNull().default({}),
  sort: jsonb("sort").notNull().default({}),
  createdAt: createdAt(),
});

// ---------- Журнал та історія змін ----------
export const auditLog = pgTable("audit_log", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  at: createdAt(),
  userId: uuid("user_id"),
  action: text("action").notNull(),
  entity: text("entity"),
  entityId: text("entity_id"),
  ip: text("ip"),
  details: jsonb("details"),
}, (t) => [index("audit_entity_idx").on(t.entity, t.entityId), index("audit_user_idx").on(t.userId, t.at)]);

export const fieldHistory = pgTable("field_history", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  entity: text("entity").notNull(),
  entityId: uuid("entity_id").notNull(),
  field: text("field").notNull(),
  oldValue: jsonb("old_value"),
  newValue: jsonb("new_value"),
  userId: uuid("user_id"),
  at: createdAt(),
}, (t) => [index("field_history_entity_idx").on(t.entity, t.entityId, t.at)]);

// ---------- Ключі інтеграцій (вводить адміністратор у CRM, зберігаються зашифрованими) ----------
export const integrationSettings = pgTable("integration_settings", {
  key: text("key").primaryKey(),
  /** AES-256-GCM, base64 */
  valueEnc: text("value_enc").notNull(),
  updatedByUserId: uuid("updated_by_user_id").references(() => users.id),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// ---------- Нотатки в листуванні ----------
/** conversationId = null - нотатка до клієнта загалом (з режиму «Уся переписка») */
export const notes = pgTable("notes", {
  id: id(),
  clientId: uuid("client_id").notNull().references(() => clients.id),
  conversationId: uuid("conversation_id").references(() => conversations.id),
  dealId: uuid("deal_id").references(() => deals.id),
  text: text("text").notNull(),
  authorUserId: uuid("author_user_id").references(() => users.id),
  createdAt: createdAt(),
  deletedAt: ts("deleted_at"),
}, (t) => [index("notes_client_idx").on(t.clientId, t.createdAt)]);

// ---------- Відгуки клієнтів (запис 91) ----------
/** Відгук після туру: текст і/або скриншоти (переписка, сторіс). Скриншоти - свідомий виняток із правила «медіа не зберігаємо». */
export const clientReviews = pgTable("client_reviews", {
  id: id(),
  clientId: uuid("client_id").notNull().references(() => clients.id),
  dealId: uuid("deal_id").references(() => deals.id),
  text: text("text"),
  authorUserId: uuid("author_user_id").references(() => users.id),
  createdAt: createdAt(),
  deletedAt: ts("deleted_at"),
}, (t) => [index("client_reviews_client_idx").on(t.clientId, t.createdAt)]);

export const clientReviewFiles = pgTable("client_review_files", {
  id: id(),
  reviewId: uuid("review_id").notNull().references(() => clientReviews.id),
  storageKey: text("storage_key").notNull(),
  mime: text("mime").notNull(),
  fileName: text("file_name"),
  sizeBytes: integer("size_bytes").notNull(),
  createdAt: createdAt(),
}, (t) => [index("client_review_files_review_idx").on(t.reviewId)]);

/** Документи клієнта (запис 101): фото паспорта, договір, квитки тощо. Файли - у сховищі CRM, шифруються, як паспорти */
export const clientDocuments = pgTable("client_documents", {
  id: id(),
  clientId: uuid("client_id").notNull().references(() => clients.id),
  dealId: uuid("deal_id").references(() => deals.id),
  /** Паспорт / Договір / Квитки / Віза / Інше */
  category: text("category").notNull().default("Інше"),
  storageKey: text("storage_key").notNull(),
  mime: text("mime").notNull(),
  fileName: text("file_name"),
  sizeBytes: integer("size_bytes").notNull(),
  uploadedByUserId: uuid("uploaded_by_user_id").references(() => users.id),
  /** Файл узято з переписки кнопкою «У документи» (запис 151) */
  sourceAttachmentId: uuid("source_attachment_id"),
  createdAt: createdAt(),
  deletedAt: ts("deleted_at"),
}, (t) => [index("client_documents_client_idx").on(t.clientId), index("client_documents_source_idx").on(t.sourceAttachmentId)]);

// ---------- Шаблони задач ----------
export const taskTemplates = pgTable("task_templates", {
  id: id(),
  title: text("title").notNull(),
  /** Термін від моменту створення, у хвилинах (1440 = через 1 день) */
  dueInMinutes: integer("due_in_minutes"),
  sort: integer("sort").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: createdAt(),
});

/** Швидкі відповіді (запис 120): заготовлені повідомлення. ownerUserId - особиста, порожньо - спільна; directionId порожньо - для всіх напрямків */
export const quickReplies = pgTable("quick_replies", {
  id: id(),
  title: text("title").notNull(),
  text: text("text").notNull(),
  directionId: uuid("direction_id").references(() => directions.id),
  ownerUserId: uuid("owner_user_id").references(() => users.id),
  createdByUserId: uuid("created_by_user_id").references(() => users.id),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index("quick_replies_owner_idx").on(t.ownerUserId)]);

/** «Кого запросити» (запис 133): кого вже запросили на виїзд */
export const departureInvites = pgTable("departure_invites", {
  departureId: uuid("departure_id").notNull().references(() => departures.id, { onDelete: "cascade" }),
  clientId: uuid("client_id").notNull().references(() => clients.id),
  byUserId: uuid("by_user_id").references(() => users.id),
  createdAt: createdAt(),
}, (t) => [primaryKey({ columns: [t.departureId, t.clientId] }), index("departure_invites_client_idx").on(t.clientId)]);

/** Хто зараз відкрив угоду (запис 31): одна строка на користувача, оновлюється кожні ~10 секунд */
export const presence = pgTable("presence", {
  userId: uuid("user_id").primaryKey().references(() => users.id),
  dealId: uuid("deal_id"),
  clientId: uuid("client_id"),
  typing: boolean("typing").notNull().default(false),
  at: ts("at").notNull().defaultNow(),
});

/** Завантаження всієї історії акаунта (Telegram через Unipile, Instagram/Facebook через Zernio) - запис 40 */
export const syncJobs = pgTable("sync_jobs", {
  id: id(),
  channelAccountId: uuid("channel_account_id").notNull().references(() => channelAccounts.id),
  status: text("status").$type<"queued" | "running" | "done" | "failed">().notNull().default("queued"),
  /** Курсор сторінок списку чатів */
  cursor: text("cursor"),
  chatsFound: integer("chats_found").notNull().default(0),
  error: text("error"),
  startedByUserId: uuid("started_by_user_id").references(() => users.id),
  createdAt: createdAt(),
  finishedAt: ts("finished_at"),
}, (t) => [index("sync_jobs_status_idx").on(t.status)]);

/** Імпорт архіву переписок Instagram («Завантажити інформацію») - запис 42. Одна розмова архіву = один рядок. */
export const importJobs = pgTable("import_jobs", {
  id: id(),
  kind: text("kind").$type<"ig_archive">().notNull(),
  channelAccountId: uuid("channel_account_id").notNull().references(() => channelAccounts.id),
  status: text("status").$type<"queued" | "running" | "done" | "failed">().notNull().default("queued"),
  /** Імʼя власника акаунта в архіві - його повідомлення вважаються нашими */
  ownerName: text("owner_name"),
  fileName: text("file_name"),
  total: integer("total").notNull().default(0),
  done: integer("done").notNull().default(0),
  messages: integer("messages").notNull().default(0),
  matched: integer("matched").notNull().default(0),
  error: text("error"),
  startedByUserId: uuid("started_by_user_id").references(() => users.id),
  createdAt: createdAt(),
  finishedAt: ts("finished_at"),
});

/** Імпорт «Головної воронки» з Kommo (записи 69, 70, 76): одна задача, сторінками по 250 угод */
export const kommoJobs = pgTable("kommo_jobs", {
  id: id(),
  status: text("status").$type<"queued" | "running" | "done" | "failed">().notNull().default("queued"),
  pipelineId: integer("pipeline_id").notNull(),
  page: integer("page").notNull().default(1),
  total: integer("total").notNull().default(0),
  leads: integer("leads").notNull().default(0),
  contacts: integer("contacts").notNull().default(0),
  clientsCreated: integer("clients_created").notNull().default(0),
  clientsLinked: integer("clients_linked").notNull().default(0),
  deals: integer("deals").notNull().default(0),
  error: text("error"),
  startedByUserId: uuid("started_by_user_id").references(() => users.id),
  createdAt: createdAt(),
  finishedAt: ts("finished_at"),
});

// ---------- Звʼязок з Kommo (запис 129): люди й чати всіх воронок, щоб CRM упізнавала своїх контактів ----------
export const kommoContactsTable = pgTable("kommo_contacts", {
  contactId: integer("contact_id").primaryKey(),
  name: text("name"),
  phones: jsonb("phones").$type<string[]>().notNull().default([]),
  emails: jsonb("emails").$type<string[]>().notNull().default([]),
  telegram: text("telegram"),
  instagram: text("instagram"),
  clientId: uuid("client_id").references(() => clients.id),
  createdAt: ts("created_at"),
  /** Коли перевірено, чи є ця людина в CRM */
  checkedAt: ts("checked_at"),
}, (t) => [index("kommo_contacts_client_idx").on(t.clientId)]);

export const kommoLeadsTable = pgTable("kommo_leads", {
  leadId: integer("lead_id").primaryKey(),
  contactId: integer("contact_id"),
  pipelineId: integer("pipeline_id").notNull(),
  pipeline: text("pipeline").notNull(),
  status: text("status").notNull(),
  /** Мітки Kommo; «Subscribe_…» ставить бот новому підписнику Instagram (запис 130) */
  tags: jsonb("tags").$type<string[]>().notNull().default([]),
  createdAt: ts("created_at").notNull(),
  updatedAt: ts("updated_at").notNull(),
}, (t) => [index("kommo_leads_contact_idx").on(t.contactId)]);

/** Розмови Kommo: один чат (chatId) з часом ділиться на кілька розмов (talkId) */
export const kommoTalks = pgTable("kommo_talks", {
  talkId: integer("talk_id").primaryKey(),
  chatId: text("chat_id").notNull(),
  contactId: integer("contact_id"),
  leadId: integer("lead_id"),
  origin: text("origin"),
  sourceId: integer("source_id"),
  createdAt: ts("created_at"),
  /** Коли тексти цієї розмови звірено з CRM і догружено */
  historyAt: ts("history_at"),
}, (t) => [index("kommo_talks_chat_idx").on(t.chatId), index("kommo_talks_contact_idx").on(t.contactId)]);

/** Час кожного повідомлення в Kommo (до секунди) - за ним чат Kommo збігається з чатом месенджера */
export const kommoMessages = pgTable("kommo_messages", {
  eventId: text("event_id").primaryKey(),
  talkId: integer("talk_id").notNull(),
  direction: directionEnum("direction").notNull(),
  at: ts("at").notNull(),
}, (t) => [index("kommo_messages_at_idx").on(t.at), index("kommo_messages_talk_idx").on(t.talkId, t.at)]);

/** Той самий чат у CRM і в Kommo - знайдено за часом повідомлень. Після злиття розмов дивимось на conversations.merged_into_id */
export const kommoChatLinks = pgTable("kommo_chat_links", {
  chatId: text("chat_id").notNull(),
  conversationId: uuid("conversation_id").notNull().references(() => conversations.id),
  hits: integer("hits").notNull(),
  createdAt: createdAt(),
}, (t) => [primaryKey({ columns: [t.chatId, t.conversationId] }), index("kommo_chat_links_conv_idx").on(t.conversationId)]);

/** Стан фонових процесів, які йдуть частинами */
export const syncState = pgTable("sync_state", {
  key: text("key").primaryKey(),
  data: jsonb("data").notNull().default({}),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const importItems = pgTable("import_items", {
  id: id(),
  jobId: uuid("job_id").notNull().references(() => importJobs.id, { onDelete: "cascade" }),
  data: jsonb("data").notNull(),
  doneAt: ts("done_at"),
  error: text("error"),
}, (t) => [index("import_items_job_idx").on(t.jobId, t.doneAt)]);

// ---------- Броні й оплати (записи 43, 53, 54): логіка таблиці «Бронювання та оплати» ----------
/** Бронь = місце туриста у виїзді за договором. Платник може бути іншою людиною (інша бронь). */
export type PlanPart = { amount?: number | null; due?: string | null };
export type BookingPlan = { advance?: PlanPart; second?: PlanPart; final?: PlanPart };

export const bookings = pgTable("bookings", {
  id: id(),
  /** № договору з таблиці або CRM (у таблиці бувають повтори, тому не унікальний) */
  contractNo: text("contract_no"),
  /** «Код запису» з таблиці (Р00001) - ключ для повторного імпорту */
  externalKey: text("external_key").unique(),
  /** Кількість місць у броні */
  seats: integer("seats").notNull().default(1),
  contractDate: date("contract_date"),
  departureId: uuid("departure_id").references(() => departures.id),
  clientId: uuid("client_id").notNull().references(() => clients.id),
  dealId: uuid("deal_id").references(() => deals.id),
  managerName: text("manager_name"),
  managerUserId: uuid("manager_user_id").references(() => users.id),
  /** Очікує оплати / Прострочено / Оплачено / Дитина / Відміна (як у таблиці) */
  status: text("status").notNull().default("Аванс"),
  priceEur: numeric("price_eur", { precision: 12, scale: 2 }),
  basePriceEur: numeric("base_price_eur", { precision: 12, scale: 2 }),
  dueDate: date("due_date"),
  payerBookingId: uuid("payer_booking_id"),
  payerName: text("payer_name"),
  cancelledAt: date("cancelled_at"),
  cancelReason: text("cancel_reason"),
  retainedEur: numeric("retained_eur", { precision: 12, scale: 2 }),
  contractUrl: text("contract_url"),
  comment: text("comment"),
  /** Роль у поїздці: Сам / Дружина / Чоловік / Син / Донька / Мама / Тато / Друг / Інше */
  role: text("role"),
  /** Рахунок, на який платить (ФОП …, Готівка, Європейський рахунок) */
  account: text("account"),
  /** Схема оплати з таблиці («Завдаток + залишок», «Складний: 50% + 50%» …) */
  paymentScheme: text("payment_scheme"),
  /** План оплат: { advance:{amount,due}, second:{amount,due}, final:{amount,due} } */
  plan: jsonb("plan").$type<BookingPlan>(),
  /** Віза: «Ми подали» / «Подався сам» / «Не потрібна» / порожньо */
  visaSubmitted: text("visa_submitted"),
  visaSubmittedAt: date("visa_submitted_at"),
  visaReceived: boolean("visa_received").notNull().default(false),
  visaReceivedAt: date("visa_received_at"),
  extraDays: text("extra_days"),
  /** Проживання (з ким) */
  accommodation: text("accommodation"),
  /** Дорога (запис 146): місто або аеропорт вильоту і рейси словами. У таблиці цього немає, вносить менеджер */
  flyFrom: text("fly_from"),
  route: text("route"),
  /** Як планує оплатити */
  payMethod: text("pay_method"),
  contractChanges: text("contract_changes"),
  firstContactAt: date("first_contact_at"),
  source: text("source").$type<"sheet" | "crm">().notNull().default("crm"),
  /** Розбіжність з таблицею після останнього імпорту (запис 110): текст для підсвічування, null - сходиться */
  mismatch: text("mismatch"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [index("bookings_client_idx").on(t.clientId), index("bookings_departure_idx").on(t.departureId), index("bookings_contract_idx").on(t.contractNo)]);

export const payments = pgTable("payments", {
  id: id(),
  bookingId: uuid("booking_id").notNull().references(() => bookings.id, { onDelete: "cascade" }),
  /** ID платежу з таблиці - щоб повторний імпорт не дублював */
  externalId: text("external_id").unique(),
  paidAt: date("paid_at").notNull(),
  amountEur: numeric("amount_eur", { precision: 12, scale: 2 }).notNull(),
  /** Аванс / 2 оплата / Повна оплата / Повернення */
  type: text("type").notNull(),
  /** Рахунок: ФОП … / Європейський рахунок / PayPal … */
  account: text("account"),
  comment: text("comment"),
  createdByUserId: uuid("created_by_user_id").references(() => users.id),
  /** Оплата внесена в CRM, але в таблиці її немає (запис 110) - підсвічується */
  mismatch: text("mismatch"),
  createdAt: createdAt(),
}, (t) => [index("payments_booking_idx").on(t.bookingId)]);

/** Гайди (записи 108, 113): PDF у CRM, публічне посилання /g/{slug}; ManyChat повідомляє CRM про відправку */
export const guides = pgTable("guides", {
  id: id(),
  /** Країна гайду - вона ж у мітці «Гайд: <країна>» */
  country: text("country").notNull(),
  slug: text("slug").notNull().unique(),
  title: text("title"),
  directionId: uuid("direction_id").references(() => directions.id),
  tagId: uuid("tag_id").references(() => tags.id),
  /** Акаунт Instagram, з якого ManyChat надсилає гайд (за ним людина склеюється з перепискою) */
  channelAccountId: uuid("channel_account_id").references(() => channelAccounts.id),
  /** Кодові слова (запис 127): людина пише одне з них у Direct, у відповідь на історію чи в коментарі - CRM рахує запит гайду */
  keywords: text("keywords").array(),
  storageKey: text("storage_key"),
  mime: text("mime"),
  fileName: text("file_name"),
  sizeBytes: integer("size_bytes"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
  deletedAt: ts("deleted_at"),
});

/** Хто отримав і хто відкрив гайд */
export const guideEvents = pgTable("guide_events", {
  id: id(),
  guideId: uuid("guide_id").notNull().references(() => guides.id, { onDelete: "cascade" }),
  clientId: uuid("client_id").references(() => clients.id),
  /** requested - людина написала кодове слово, sent - у переписці пішло посилання на гайд, opened - людина відкрила посилання */
  kind: text("kind").notNull(),
  username: text("username"),
  externalId: text("external_id"),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  meta: jsonb("meta"),
}, (t) => [index("guide_events_guide_idx").on(t.guideId, t.at), index("guide_events_client_idx").on(t.clientId)]);

/**
 * Маленькі копії превʼю (запис 119): пост, історія, креатив. Посилання Instagram на картинки протухають,
 * тому CRM зберігає стиснуту копію до ~60 КБ. key - джерело (наприклад, att:<id>, ad:<adId>, post:<id>)
 */
export const mediaPreviews = pgTable("media_previews", {
  key: text("key").primaryKey(),
  storageKey: text("storage_key"),
  mime: text("mime"),
  sizeBytes: integer("size_bytes"),
  /** ok / failed (джерело вже недоступне) */
  status: text("status").notNull().default("ok"),
  createdAt: createdAt(),
});
