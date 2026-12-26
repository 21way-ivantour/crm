import type { NextRequest } from "next/server";
import { asc, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { db, schema } from "../../../../db/client";
import { audit } from "../../../../domain/audit";
import { ensureWebhookSecrets, getSecret, isSecretKey, secretSource, SECRET_KEYS, setSecret, type SecretKey } from "../../../../lib/settings";
import { AppError } from "../../../../lib/errors";
import { actorOf, body, handle, requireUser } from "../../../../server/http";
import { syncStatus } from "../../../../domain/history";
import { kommoStatus } from "../../../../domain/kommo";
import { kommoPeopleStatus } from "../../../../domain/kommoPeople";
import { previewStats } from "../../../../domain/previews";
import { backupState } from "../../../../domain/backup";
import { lastSheetImport } from "../../../../domain/bookings";
import { sheetStatus } from "../../../../domain/bookingSheet";
import { can } from "../../../../lib/permissions";

/** Сторінка «Інтеграції»: ключі посередників, готові адреси вебхуків, підключені акаунти */
export const GET = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "settings", "edit");
  await ensureWebhookSecrets(u.id);
  const base = (process.env.APP_URL || req.nextUrl.origin).replace(/\/$/, "");
  const keys = await Promise.all((Object.keys(SECRET_KEYS) as SecretKey[]).filter((k) => SECRET_KEYS[k].kind !== "internal").map(async (k) => {
    const v = await getSecret(k);
    const meta = SECRET_KEYS[k];
    return {
      key: k, label: meta.label, kind: meta.kind, source: await secretSource(k),
      // Ключі API назад не показуємо - лише останні 4 символи; секрети вебхуків потрібні для копіювання
      preview: !v ? null : meta.kind === "webhook" ? v : k === "UNIPILE_DSN" || k === "KOMMO_DOMAIN" || k === "AD_SPEND_EUR_RATE" ? v : `••••${v.slice(-4)}`,
    };
  }));
  const s = async (k: SecretKey) => encodeURIComponent((await getSecret(k)) ?? "");
  const webhooks = {
    zernio: `${base}/api/webhooks/zernio`,
    unipile: `${base}/api/webhooks/unipile`,
    chatplace: `${base}/api/webhooks/chatplace?secret=${await s("CHATPLACE_WEBHOOK_SECRET")}`,
    tilda: `${base}/api/webhooks/tilda?secret=${await s("TILDA_WEBHOOK_SECRET")}`,
    mcp: `${base}/api/mcp/${await s("MCP_TOKEN")}`,
  };
  const accounts = await db.select({
    id: schema.channelAccounts.id, provider: schema.channelAccounts.provider, platform: schema.channelAccounts.platform,
    externalId: schema.channelAccounts.externalId, name: schema.channelAccounts.name, isActive: schema.channelAccounts.isActive,
    lastEventAt: schema.channelAccounts.lastEventAt, ownerUserId: schema.channelAccounts.ownerUserId,
  }).from(schema.channelAccounts).orderBy(asc(schema.channelAccounts.platform), asc(schema.channelAccounts.name));
  const [ads] = await db.execute(sql`select count(*)::int as total, count(*) filter (where status = 'active')::int as active, max(synced_at) as synced from ad_catalog where synced_at is not null`) as unknown as { total: number; active: number; synced: string | null }[];
  return { keys, webhooks, accounts, sync: await syncStatus(), ads, kommo: await kommoStatus(), kommoPeople: await kommoPeopleStatus(db), previews: await previewStats(), bookingSheet: await lastSheetImport(db), sheet: await sheetStatus(),
    backup: { ...(await backupState(db)), canDownload: can(u.permissions, "users", "edit") } };
});

/** Зберегти ключ (value: null - видалити) або створити новий секрет вебхука (regenerate: true) */
export const POST = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "settings", "edit");
  const b = await body(req, z.object({ key: z.string(), value: z.string().trim().max(2000).nullable().optional(), regenerate: z.boolean().optional() }));
  if (!isSecretKey(b.key)) throw new AppError("bad_key", "Невідомий ключ");
  const meta = SECRET_KEYS[b.key];
  if (meta.kind === "internal") throw new AppError("bad_key", "Це значення CRM оновлює сама");
  if (b.regenerate) {
    if (meta.kind !== "webhook") throw new AppError("bad_key", "Новий секрет можна створити лише для вебхука");
    await setSecret(b.key, randomBytes(24).toString("base64url"), u.id);
  } else {
    await setSecret(b.key, b.value ?? null, u.id);
  }
  // Значення в журнал не пишемо - лише факт зміни
  await audit(db, actorOf(u, req), b.regenerate ? "integration.secret_regenerated" : "integration.key_set", "integration", undefined, { key: b.key });
  return { ok: true };
});
