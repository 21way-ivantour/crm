import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/** Безпечне читання вкладених полів: pick(obj, "data.message.id", "message.id") */
export function pick(obj: unknown, ...paths: string[]): any {
  for (const p of paths) {
    let cur: any = obj;
    for (const k of p.split(".")) {
      if (cur == null || typeof cur !== "object") { cur = undefined; break; }
      cur = cur[k];
    }
    if (cur !== undefined && cur !== null && cur !== "") return cur;
  }
  return undefined;
}

export const str = (v: unknown): string | null => (v === undefined || v === null || v === "" ? null : String(v));

/** Час від посередника: рядок ISO або число (секунди чи мілісекунди), і числом, і текстом. Не розібрали - null */
export function parseDate(v: unknown): Date | null {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : /^\d{10,13}(\.\d+)?$/.test(String(v).trim()) ? Number(v) : null;
  const d = n === null ? new Date(String(v)) : new Date(n < 1e12 ? n * 1000 : n);
  return isNaN(d.getTime()) ? null : d;
}

export const toDate = (v: unknown, fallback = new Date()): Date => parseDate(v) ?? fallback;

export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

export function hmacHex(secret: string, body: string) {
  return createHmac("sha256", secret).update(body).digest("hex");
}

export const sha = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 40);

/** Перевірка простого секрету: заголовок X-CRM-Secret або параметр ?secret= */
export function checkSharedSecret(expected: string | undefined, headers: Headers, url: URL): boolean {
  if (!expected) return false;
  const got = headers.get("x-crm-secret") ?? url.searchParams.get("secret") ?? "";
  return safeEqual(got, expected);
}

export function attachmentKind(t: unknown): "image" | "video" | "audio" | "file" | "sticker" | "other" {
  const s = String(t ?? "").toLowerCase();
  if (s.includes("image") || s.includes("photo") || s === "img") return "image";
  if (s.includes("video")) return "video";
  if (s.includes("audio") || s.includes("voice")) return "audio";
  if (s.includes("sticker")) return "sticker";
  if (s.includes("file") || s.includes("document")) return "file";
  return "other";
}
