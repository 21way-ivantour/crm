/** Єдиний внутрішній формат подій від усіх посередників (Zernio, Unipile, ChatPlace, Tilda). */
import type { Referral } from "../domain/touchpoints";

export type Platform = "instagram" | "messenger" | "whatsapp" | "telegram" | "email" | "site" | "lead_form" | "phone" | "manual";
export type Provider = "zernio" | "unipile" | "chatplace" | "tilda" | "meta_leads" | "gmail" | "ringostat" | "kommo_import" | "manual";

export type ContactInfo = {
  externalUserId: string;
  username?: string | null;
  displayName?: string | null;
  /** Телефон із профілю (WhatsApp-номер, форма) - надійний для склейки */
  phone?: string | null;
  email?: string | null;
  /** Аватарка з профілю (посилання посередника; посилання Instagram з часом застарівають) */
  avatarUrl?: string | null;
};

export type AttachmentIn = { kind: "image" | "video" | "audio" | "file" | "sticker" | "other"; url?: string | null; mime?: string | null; fileName?: string | null; sizeBytes?: number | null };

export type AccountRef = { provider: Provider; platform: Platform; accountExternalId: string; accountName?: string | null };

export type MessageEvent = AccountRef & {
  kind: "message";
  conversationExternalId: string;
  conversationKind: "direct" | "group";
  groupTitle?: string | null;
  /** Співрозмовник (для direct). Для group - автор повідомлення, якщо це клієнт. */
  contact: ContactInfo | null;
  message: {
    externalId: string;
    direction: "in" | "out";
    /** user - з CRM; native_app - з телефону менеджера; automation - бот/автовідповідь */
    senderType: "client" | "user" | "native_app" | "automation";
    text: string | null;
    sentAt: Date;
    attachments: AttachmentIn[];
    replyToExternalId?: string | null;
    senderExternalId?: string | null;
    senderName?: string | null;
    /** Додаткові дані: для коментарів - пост, оголошення, ID коментаря */
    meta?: Record<string, unknown> | null;
  };
  referral?: Referral | null;
  /** Джерело нової угоди, якщо це не звичайне повідомлення (коментар під постом) */
  inquiryHint?: "comment" | null;
  /** Тип чату і співрозмовника треба уточнити в посередника (Unipile v2 не передає їх у події) */
  chatLookup?: boolean;
  /** Повідомлення з минулої переписки (догрузка історії): без лічильників непрочитаних і без нових угод */
  history?: boolean;
};

export type EditEvent = AccountRef & { kind: "message_edited"; conversationExternalId: string; externalId: string; platformMessageId?: string | null; text: string | null; at: Date };
export type DeleteEvent = AccountRef & { kind: "message_deleted"; conversationExternalId: string; externalId: string; platformMessageId?: string | null; at: Date };
/** Рекламний перехід без тексту (Zernio referral.received / conversation.started) */
export type ReferralEvent = AccountRef & { kind: "referral"; conversationExternalId?: string | null; contact: ContactInfo; referral: Referral; at: Date };
/** Підписка в ChatPlace */
export type SubscriptionEvent = AccountRef & { kind: "subscription"; contact: ContactInfo; at: Date; trigger?: string | null; referral?: Referral | null };
/** Заявка з сайту або лід-форми */
export type LeadEvent = AccountRef & {
  kind: "lead"; externalId: string; contact: ContactInfo & { name?: string | null }; at: Date;
  formName?: string | null; fields: Record<string, string>; referral?: Referral | null; directionHint?: string | null;
};
/** Реакція на повідомлення (емодзі): від клієнта або від нас. targetExternalId - ID повідомлення, на яке реагують */
export type ReactionEvent = AccountRef & {
  kind: "reaction"; conversationExternalId: string; targetExternalId: string | null; emoji: string | null; removed: boolean;
  fromClient: boolean; contact: ContactInfo | null; externalId: string; at: Date; chatLookup?: boolean;
};
export type IgnoredEvent = { kind: "ignored"; reason: string };

export type NormalizedEvent = MessageEvent | EditEvent | DeleteEvent | ReactionEvent | ReferralEvent | SubscriptionEvent | LeadEvent | IgnoredEvent;

export type ParsedWebhook = { externalEventId: string; eventType: string; events: NormalizedEvent[] };
