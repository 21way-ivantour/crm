import type { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "../../../../../db/client";
import { audit } from "../../../../../domain/audit";
import { startAccountSync } from "../../../../../domain/history";
import { unipileCreateWebhook, unipileListAccounts } from "../../../../../connectors/unipileApi";
import { setSecret } from "../../../../../lib/settings";
import { AppError } from "../../../../../lib/errors";
import { actorOf, body, handle, requireUser } from "../../../../../server/http";

/**
 * Дії на сторінці «Інтеграції» (запис 40):
 * - unipile_webhook: створити вебхук у Unipile на адресу CRM і зберегти його секрет (без копіювання вручну);
 * - unipile_accounts: підтягнути з Unipile список підключених Telegram-акаунтів;
 * - sync: завантажити всю минулу переписку акаунта.
 */
export const POST = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "settings", "edit");
  const b = await body(req, z.object({ action: z.enum(["unipile_webhook", "unipile_accounts", "sync"]), accountId: z.string().uuid().optional() }));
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
  if (!b.accountId) throw new AppError("bad_request", "Не вказано акаунт");
  const acc = await db.query.channelAccounts.findFirst({ where: eq(schema.channelAccounts.id, b.accountId) });
  if (!acc || (acc.provider !== "unipile" && acc.provider !== "zernio")) throw new AppError("bad_request", "Для цього акаунта завантаження історії немає");
  const job = await startAccountSync(acc.id, u.id);
  await audit(db, actor, "integration.history_sync", "integration", undefined, { account: acc.id });
  return { ok: true, jobId: job.id };
});
