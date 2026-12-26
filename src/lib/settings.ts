/**
 * Ключі й секрети інтеграцій. Адміністратор вводить їх на сторінці «Інтеграції» - без терміналу.
 * У базі лежать лише зашифровано (AES-256-GCM; ключ - FILES_ENCRYPTION_KEY або похідний від SESSION_SECRET).
 * Якщо значення в базі немає - береться з .env (так працювало раніше).
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, schema } from "../db/client";

export const SECRET_KEYS = {
  ZERNIO_API_KEY: { label: "Ключ API", kind: "api" },
  UNIPILE_DSN: { label: "Адреса DSN (стара версія API)", kind: "api" },
  UNIPILE_API_KEY: { label: "Ключ API (версія 2)", kind: "api" },
  ZERNIO_WEBHOOK_SECRET: { label: "Секрет вебхука", kind: "webhook" },
  /** Версія 2: секрет видає сам Unipile при створенні вебхука - CRM записує його кнопкою або його вставляють вручну */
  UNIPILE_WEBHOOK_SECRET: { label: "Секрет вебхука з кабінету", kind: "api" },
  KOMMO_DOMAIN: { label: "Адреса акаунта", kind: "api" },
  KOMMO_TOKEN: { label: "Довгостроковий токен", kind: "api" },
  AD_SPEND_EUR_RATE: { label: "Курс $ до EUR вручну", kind: "api" },
  /** Курс, який CRM оновлює сама: «курс|дата|валюта» */
  AD_SPEND_EUR_RATE_AUTO: { label: "Реклама: автоматичний курс", kind: "internal" },
  /** Google Таблиця броней (запис 151): зберігається окремою дією на «Інтеграціях», CRM читає її щогодини */
  BOOKING_SHEET_URL: { label: "Посилання на таблицю броней", kind: "internal" },
  CHATPLACE_WEBHOOK_SECRET: { label: "Секрет", kind: "webhook" },
  TILDA_WEBHOOK_SECRET: { label: "Секрет", kind: "webhook" },
  MANYCHAT_WEBHOOK_SECRET: { label: "Секрет", kind: "webhook" },
  /** Коннектор CRM для Claude (запис 117): ключ у адресі коннектора, лише читання */
  MCP_TOKEN: { label: "Ключ коннектора", kind: "webhook" },
} as const;
export type SecretKey = keyof typeof SECRET_KEYS;
export const isSecretKey = (k: string): k is SecretKey => k in SECRET_KEYS;

function cryptoKey(): Buffer {
  const k = process.env.FILES_ENCRYPTION_KEY;
  if (k) {
    const b = Buffer.from(k, "base64");
    if (b.length === 32) return b;
  }
  const s = process.env.SESSION_SECRET;
  if (!s) throw new Error("На сервері не задано FILES_ENCRYPTION_KEY або SESSION_SECRET - нема чим зашифрувати ключі");
  return createHash("sha256").update(`integration-settings:${s}`).digest();
}

export function sealValue(v: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", cryptoKey(), iv);
  const body = Buffer.concat([c.update(v, "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString("base64");
}

export function openValue(enc: string): string {
  const b = Buffer.from(enc, "base64");
  const d = createDecipheriv("aes-256-gcm", cryptoKey(), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8");
}

const TTL = 30_000;
let cache: { at: number; values: Map<string, string> } | null = null;

async function loadAll(): Promise<Map<string, string>> {
  if (cache && Date.now() - cache.at < TTL) return cache.values;
  const rows = await db.select().from(schema.integrationSettings);
  const values = new Map<string, string>();
  for (const r of rows) {
    try { values.set(r.key, openValue(r.valueEnc)); } catch { /* ключ шифрування змінився - значення недоступне */ }
  }
  cache = { at: Date.now(), values };
  return values;
}

export const clearSettingsCache = () => { cache = null; };

/** Значення з бази, інакше з .env */
export async function getSecret(key: SecretKey): Promise<string | undefined> {
  const v = (await loadAll()).get(key);
  return v || process.env[key] || undefined;
}

export async function setSecret(key: SecretKey, value: string | null, userId: string | null) {
  if (value === null || value === "") {
    await db.delete(schema.integrationSettings).where(eq(schema.integrationSettings.key, key));
  } else {
    await db.insert(schema.integrationSettings).values({ key, valueEnc: sealValue(value), updatedByUserId: userId })
      .onConflictDoUpdate({ target: schema.integrationSettings.key, set: { valueEnc: sealValue(value), updatedByUserId: userId, updatedAt: new Date() } });
  }
  clearSettingsCache();
}

/** Секрети вебхуків створюються автоматично, якщо їх немає або вони закороткі (менше 16 символів - легко підібрати) */
export async function ensureWebhookSecrets(userId: string | null) {
  for (const [k, meta] of Object.entries(SECRET_KEYS) as [SecretKey, (typeof SECRET_KEYS)[SecretKey]][]) {
    if (meta.kind === "webhook" && ((await getSecret(k)) ?? "").length < 16) await setSecret(k, randomBytes(24).toString("base64url"), userId);
  }
}

/** Звідки значення: база, .env чи ніде */
export async function secretSource(key: SecretKey): Promise<"db" | "env" | null> {
  if ((await loadAll()).get(key)) return "db";
  return process.env[key] ? "env" : null;
}
