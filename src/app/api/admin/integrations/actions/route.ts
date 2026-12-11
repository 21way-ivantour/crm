import type { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "../../../../../db/client";
import { audit } from "../../../../../domain/audit";
import { startAccountSync } from "../../../../../domain/history";
import { runAdSync } from "../../../../../domain/ads";
import { KOMMO_MAIN_PIPELINE, startKommoImport } from "../../../../../domain/kommo";
import { autoLinkClients } from "../../../../../domain/autolink";
import { kommoPipelineStatuses } from "../../../../../connectors/kommoApi";
import { unipileCreateWebhook, unipileListAccounts } from "../../../../../connectors/unipileApi";
import { setSecret } from "../../../../../lib/settings";
import { AppError } from "../../../../../lib/errors";
import { actorOf, body, handle, requireUser } from "../../../../../server/http";

/**
 * Дії на сторінці «Інтеграції» (запис 40):
 * - unipile_webhook: створити вебхук у Unipile на адресу CRM і зберегти його секрет (без копіювання вручну);
 * - unipile_accounts: підтягнути з Unipile список підключених Telegram-акаунтів;
 * - sync: завантажити всю минулу переписку акаунта;
 * - ads_sync: оновити каталог оголошень з рекламного кабінету (записи 44, 56).
 */
export const POST = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "settings", "edit");
  const b = await body(req, z.object({ action: z.enum(["unipile_webhook", "unipile_accounts", "sync", "ads_sync", "kommo_import", "kommo_check", "autolink", "groups_resync"]), accountId: z.string().uuid().optional() }));
  const actor = actorOf(u, req);
  const wrap = async <T>(f: () => Promise<T>) => {
    try { return await f(); } catch (e) { throw new AppError("provider_error", (e as Error).message.slice(0, 300)); }
  };
  if (b.action === "unipile_webhook") {
    const base = (process.env.APP_URL || req.nextUrl.origin).replace(/\/$/, "");
    const w = await wrap(() => unipileCreateWebhook(`${base}/api/webhooks/unipile`));
    await setSecret("UNIPILE_WEBHOOK_SECRET", w.secret, u.id);
    await audit(db, actor, "integration.unipile_webhook", "integration", undefined, { id: w.id });
    return { ok: true };
  }
  if (b.action === "unipile_accounts") {
    const list = await wrap(() => unipileListAccounts());
    let added = 0;
    for (const a of list) {
      const found = await db.query.channelAccounts.findFirst({ where: and(eq(schema.channelAccounts.provider, "unipile"), eq(schema.channelAccounts.externalId, a.id)) });
      if (found) continue;
      await db.insert(schema.channelAccounts).values({ provider: "unipile", platform: "telegram", externalId: a.id, name: `Telegram ${a.name}` }).onConflictDoNothing();
      added++;
    }
    return { ok: true, found: list.length, added };
  }
  if (b.action === "ads_sync") {
    const n = await wrap(() => runAdSync(true));
    await audit(db, actor, "integration.ads_sync", "integration", undefined, { ads: n });
    return { ok: true, ads: n };
  }
  if (b.action === "kommo_check") {
    const p = await wrap(() => kommoPipelineStatuses(KOMMO_MAIN_PIPELINE));
    return { ok: true, pipeline: p.name, stages: p.statuses.length };
  }
  if (b.action === "kommo_import") {
    await wrap(() => kommoPipelineStatuses(KOMMO_MAIN_PIPELINE));
    const job = await startKommoImport(u.id);
    await audit(db, actor, "integration.kommo_import", "integration", undefined, { job: job.id });
    return { ok: true, jobId: job.id };
  }
  if (b.action === "groups_resync") {
    // Запис 65: групи без старої історії - завантажити всю переписку груп заново (дублів не буде, повідомлення звіряються за ID)
    const r = await db.update(schema.conversations).set({ historySyncedAt: null, historyAttempts: 0 })
      .where(and(eq(schema.conversations.kind, "group"), eq(schema.conversations.isChannel, false))).returning({ id: schema.conversations.id });
    await audit(db, actor, "integration.groups_resync", "integration", undefined, { groups: r.length });
    return { ok: true, found: r.length };
  }
  if (b.action === "autolink") {
    const r = await autoLinkClients(db);
    await audit(db, actor, "integration.autolink", "integration", undefined, r);
    return { ok: true, ...r };
  }
  if (!b.accountId) throw new AppError("bad_request", "Не вказано акаунт");
  const acc = await db.query.channelAccounts.findFirst({ where: eq(schema.channelAccounts.id, b.accountId) });
  if (!acc || (acc.provider !== "unipile" && acc.provider !== "zernio")) throw new AppError("bad_request", "Для цього акаунта завантаження історії немає");
  const job = await startAccountSync(acc.id, u.id);
  await audit(db, actor, "integration.history_sync", "integration", undefined, { account: acc.id });
  return { ok: true, jobId: job.id };
});
