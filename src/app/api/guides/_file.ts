import { AppError } from "../../../lib/errors";
import { storage } from "../../../lib/storage";

const MAX = 40 * 1024 * 1024;

/** PDF гайду з форми (поле file): до 40 МБ */
export async function guideFile(fd: FormData | null) {
  const f = fd?.get("file");
  if (!f || typeof f === "string") return null;
  if (f.type !== "application/pdf" && !/\.pdf$/i.test(f.name)) throw new AppError("bad_type", "Гайд має бути PDF");
  if (f.size > MAX) throw new AppError("too_large", "Файл завеликий (до 40 МБ)");
  const storageKey = await storage().put(Buffer.from(await f.arrayBuffer()), { ext: "pdf", sensitive: false });
  return { storageKey, mime: "application/pdf", fileName: f.name.slice(0, 200), sizeBytes: f.size };
}

export const str = (fd: FormData | null, k: string) => {
  const v = fd?.get(k);
  return typeof v === "string" ? (v.trim() || null) : undefined;
};
