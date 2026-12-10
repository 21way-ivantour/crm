import { eq } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import type { MessageEvent } from "../src/connectors/types";

let n = 0;
export const uid = (p = "id") => `${p}-${++n}-${Math.random().toString(36).slice(2, 8)}`;

export function igMessage(o: {
  account?: string; user: string; username?: string; name?: string; text?: string; out?: boolean; native?: boolean;
  at?: Date; referral?: MessageEvent["referral"]; conv?: string; id?: string; platform?: MessageEvent["platform"]; provider?: MessageEvent["provider"]; phone?: string;
}): MessageEvent {
  return {
    kind: "message", provider: o.provider ?? "zernio", platform: o.platform ?? "instagram", accountExternalId: o.account ?? "ig-1",
    conversationExternalId: o.conv ?? `conv-${o.account ?? "ig-1"}-${o.user}`, conversationKind: "direct",
    contact: { externalUserId: o.user, username: o.username ?? null, displayName: o.name ?? null, phone: o.phone ?? null },
    message: {
      externalId: o.id ?? uid("m"), direction: o.out ? "out" : "in", senderType: o.out ? (o.native === false ? "user" : "native_app") : "client",
      text: o.text ?? "Привіт", sentAt: o.at ?? new Date(), attachments: [],
    },
    referral: o.referral ?? null,
  };
}

export async function dealsOf(clientId: string) {
  return db.select({ d: schema.deals, stage: schema.stages.code }).from(schema.deals)
    .innerJoin(schema.stages, eq(schema.stages.id, schema.deals.stageId)).where(eq(schema.deals.clientId, clientId));
}

export async function dealTags(dealId: string) {
  return (await db.select({ code: schema.tags.code }).from(schema.dealTags).innerJoin(schema.tags, eq(schema.tags.id, schema.dealTags.tagId))
    .where(eq(schema.dealTags.dealId, dealId))).map((r) => r.code).sort();
}
