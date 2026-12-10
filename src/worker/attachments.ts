/** Завантаження вкладень із месенджерів у наше сховище (посилання посередників живуть недовго) */
import { and, asc, eq, lt } from "drizzle-orm";
import { db, schema } from "../db/client";
import { storage } from "../lib/storage";
import { getSecret } from "../lib/settings";

const MAX_BYTES = 50 * 1024 * 1024;

async function fetchBytes(url: string): Promise<{ data: Buffer; mime: string | null }> {
  let res: Response;
  if (url.startsWith("unipile://")) {
    const [messageId, attId] = url.slice("unipile://".length).split("/");
    const dsn = await getSecret("UNIPILE_DSN");
    const key = await getSecret("UNIPILE_API_KEY");
    if (!dsn || !key) throw new Error("Не задано UNIPILE_DSN / UNIPILE_API_KEY");
    res = await fetch(`https://${dsn.replace(/^https?:\/\//, "")}/api/v1/messages/${messageId}/attachments/${attId}`, { headers: { "X-API-KEY": key } });
  } else {
    res = await fetch(url);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const len = Number(res.headers.get("content-length") ?? 0);
  if (len > MAX_BYTES) throw new Error("Файл завеликий");
  const data = Buffer.from(await res.arrayBuffer());
  if (data.length > MAX_BYTES) throw new Error("Файл завеликий");
  return { data, mime: res.headers.get("content-type") };
}

export async function downloadPendingAttachments(limit = 10) {
  const rows = await db.select().from(schema.attachments)
    .where(and(eq(schema.attachments.status, "pending"), lt(schema.attachments.downloadAttempts, 5)))
    .orderBy(asc(schema.attachments.createdAt)).limit(limit);
  for (const a of rows) {
    try {
      const { data, mime } = await fetchBytes(a.originalUrl!);
      const ext = (a.fileName?.split(".").pop() ?? mime?.split("/").pop() ?? "").slice(0, 8);
      const key = await storage().put(data, { ext, sensitive: a.isSensitive });
      await db.update(schema.attachments).set({ status: "stored", storageKey: key, sizeBytes: data.length, mime: a.mime ?? mime }).where(eq(schema.attachments.id, a.id));
    } catch {
      const attempts = a.downloadAttempts + 1;
      await db.update(schema.attachments).set({ downloadAttempts: attempts, status: attempts >= 5 ? "failed" : "pending" }).where(eq(schema.attachments.id, a.id));
    }
  }
  return rows.length;
}
