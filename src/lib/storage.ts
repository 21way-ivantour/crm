/**
 * Сховище файлів. Зараз - папка на сервері (STORAGE_LOCAL_DIR). Для S3-сумісного сховища (Hetzner Object Storage)
 * додається другий драйвер з тим самим інтерфейсом. Чутливі документи (паспорти) шифруються AES-256-GCM
 * ключем FILES_ENCRYPTION_KEY (32 байти в base64), який зберігається лише на сервері.
 */
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile, unlink } from "node:fs/promises";
import path from "node:path";

export interface Storage {
  put(data: Buffer, opts: { ext?: string; sensitive?: boolean }): Promise<string>;
  get(key: string): Promise<Buffer>;
  remove(key: string): Promise<void>;
}

function encKey(): Buffer | null {
  const k = process.env.FILES_ENCRYPTION_KEY;
  if (!k) return null;
  const b = Buffer.from(k, "base64");
  if (b.length !== 32) throw new Error("FILES_ENCRYPTION_KEY має бути 32 байти в base64");
  return b;
}

export function encrypt(data: Buffer): Buffer {
  const key = encKey();
  if (!key) throw new Error("Не задано FILES_ENCRYPTION_KEY для шифрування чутливих файлів");
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([c.update(data), c.final()]);
  return Buffer.concat([Buffer.from("ENC1"), iv, c.getAuthTag(), body]);
}

export function decrypt(data: Buffer): Buffer {
  if (data.subarray(0, 4).toString() !== "ENC1") return data;
  const key = encKey();
  if (!key) throw new Error("Не задано FILES_ENCRYPTION_KEY");
  const iv = data.subarray(4, 16);
  const tag = data.subarray(16, 32);
  const d = createDecipheriv("aes-256-gcm", key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(data.subarray(32)), d.final()]);
}

export class LocalStorage implements Storage {
  constructor(private root = process.env.STORAGE_LOCAL_DIR ?? "./storage") {}
  private full(key: string) {
    const p = path.resolve(this.root, key);
    if (!p.startsWith(path.resolve(this.root) + path.sep)) throw new Error("bad key");
    return p;
  }
  async put(data: Buffer, opts: { ext?: string; sensitive?: boolean }) {
    const d = new Date();
    const key = `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${randomUUID()}${opts.ext ? "." + opts.ext.replace(/[^a-z0-9]/gi, "") : ""}`;
    const p = this.full(key);
    await mkdir(path.dirname(p), { recursive: true });
    await writeFile(p, opts.sensitive ? encrypt(data) : data);
    return key;
  }
  async get(key: string) { return decrypt(await readFile(this.full(key))); }
  async remove(key: string) { await unlink(this.full(key)).catch(() => {}); }
}

let instance: Storage | null = null;
export function storage(): Storage {
  if (!instance) instance = new LocalStorage();
  return instance;
}
export function setStorage(s: Storage) { instance = s; }
