export type Stage = { id: string; code: string; name: string; sort: number; kind: "open" | "won" | "lost"; color: string | null; pipelineId: string };
export type Pipeline = { id: string; code: string; name: string; isActive?: boolean; sort?: number; stages: Stage[] };
export type UserLite = { id: string; fullName: string; hasAvatar?: boolean };
export type Direction = { id: string; name: string };
export type Deal = {
  id: string; clientId: string; pipelineId: string; stageId: string; status: "open" | "won" | "lost"; title: string;
  responsibleUserId: string | null; amountEur: string | null; directionId: string | null; departureId: string | null;
  inquiryType: string | null; isRepeat: boolean; lastActivityAt: string; unreadCount: number; firstResponseAt: string | null;
  createdAt: string; lostReason: string | null; firstTouchpointId: string | null; lastTouchpointId: string | null; deletedAt: string | null;
  advancePaidAt?: string | null; boardPosition?: number | null; advanceAmountEur?: string | null; stageChangedAt?: string;
};
export type Touchpoint = {
  id: string; occurredAt: string; inquiryType: string; audience: string | null; adId: string | null; adTitle: string | null;
  campaignName: string | null; adsetName: string | null; geo: string | null; utmSource: string | null; utmCampaign: string | null; dealId: string | null; raw?: unknown;
  utmMedium?: string | null; utmContent?: string | null; utmTerm?: string | null; adSource?: string | null; ctwaClid?: string | null;
};
export type Client = {
  id: string; displayName: string; firstName: string | null; lastName: string | null; birthDate: string | null;
  primaryPhone: string | null; primaryEmail: string | null; notes: string | null; responsibleUserId: string | null;
  firstTouchAt: string | null; lastActivityAt: string | null; createdAt: string;
  customFields?: Record<string, unknown>; excludedAt?: string | null; excludedReason?: string | null;
  avatarUrl?: string | null; customerSince?: string | null; country?: string | null;
};
export type ClientCard = {
  client: Client;
  contacts: { id: string; kind: string; value: string; origin: string }[];
  identities: { identity: { id: string; username: string | null; displayName: string | null; externalUserId: string; isProvisional: boolean; avatarUrl?: string | null }; account: { id: string; name: string; platform: string } }[];
  deals: Deal[]; touchpoints: Touchpoint[]; tags: { code: string; name: string; color: string | null }[];
  merges: { id: string; mergedClientId: string; mergedName: string; reason: string; createdAt: string }[];
  passport?: Passport | null; hasPassport?: boolean;
};
export type Passport = { fullNameLatin?: string; series?: string; number?: string; issuedAt?: string; validUntil?: string; issuedBy?: string; nationality?: string };
export type Duplicate = { id: string; clientA: string; clientB: string; nameA: string; nameB: string; reason: string; createdAt: string };
export type TimelineItem = { message: Omit<Message, "attachments"> & { conversationId: string }; platform: string; account: string };
export type InboxItem = {
  conversation: { id: string; kind: "direct" | "group"; title: string | null; clientId: string | null; lastMessageAt: string | null; unreadCount: number; assignedUserId: string | null; lastInboundAt: string | null; lastOutboundAt: string | null };
  account: { id: string; name: string; platform: string; ownerUserId?: string | null };
  client: { id: string; displayName: string; primaryPhone: string | null } | null;
  lastText: string | null;
};
export type Message = {
  id: string; direction: "in" | "out"; senderType: "client" | "user" | "native_app" | "automation" | "system";
  senderUserId: string | null; senderName: string | null; text: string | null; sentAt: string; editedAt: string | null; deletedAt: string | null;
  attachments: { id: string; kind: string; fileName: string | null; status: string }[];
  meta?: Record<string, unknown> | null;
};
