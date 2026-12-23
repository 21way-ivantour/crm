/**
 * Відгуки клієнтів (запис 91): текст і/або скриншоти (переписка в CRM чи Telegram, сторіс).
 * Скриншоти зберігаються в сховищі CRM - свідомий виняток із правила «медіа не зберігаємо» (рішення Михаила 14.12).
 * Якщо на сервері задано FILES_ENCRYPTION_KEY - файли шифруються, як паспорти.
 */
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { schema, type Executor } from "../db/client";
import { AppError, notFound } from "../lib/errors";
import { storage } from "../lib/storage";
import { audit, type Actor } from "./audit";

export const REVIEW_MAX_FILE = 15 * 1024 * 1024;
export const REVIEW_MAX_FILES = 10;
const IMAGE = /^image\/(png|jpe?g|webp|gif|heic|heif)$/i;

export type ReviewFileIn = { data: Buffer; name: string; type: string };

export async function listReviews(ex: Executor, clientId: string) {
  const reviews = await ex.select({ r: schema.clientReviews, author: schema.users.fullName }).from(schema.clientReviews)
    .leftJoin(schema.users, eq(schema.users.id, schema.clientReviews.authorUserId))
    .where(and(eq(schema.clientReviews.clientId, clientId), isNull(schema.clientReviews.deletedAt)))
    .orderBy(desc(schema.clientReviews.createdAt));
  const ids = reviews.map((x) => x.r.id);
  const files = ids.length ? await ex.select({ id: schema.clientReviewFiles.id, reviewId: schema.clientReviewFiles.reviewId, fileName: schema.clientReviewFiles.fileName, mime: schema.clientReviewFiles.mime })
    .from(schema.clientReviewFiles).where(inArray(schema.clientReviewFiles.reviewId, ids)).orderBy(schema.clientReviewFiles.createdAt) : [];
  return reviews.map(({ r, author }) => ({
    id: r.id, text: r.text, dealId: r.dealId, createdAt: r.createdAt, author,
    files: files.filter((f) => f.reviewId === r.id).map((f) => ({ id: f.id, fileName: f.fileName, url: `/api/reviews/files/${f.id}` })),
  }));
}

export async function addReview(ex: Executor, actor: Actor, clientId: string, input: { text: string | null; dealId: string | null; files: ReviewFileIn[] }) {
  const text = input.text?.trim() || null;
  if (!text && !input.files.length) throw new AppError("empty", "Додайте текст відгуку або скриншот");
  if (input.files.length > REVIEW_MAX_FILES) throw new AppError("too_many", `Не більше ${REVIEW_MAX_FILES} скриншотів за раз`);
  for (const f of input.files) {
    if (!IMAGE.test(f.type)) throw new AppError("not_image", `«${f.name}» - не картинка. Додавайте скриншоти (PNG, JPG, WEBP)`);
    if (f.data.length > REVIEW_MAX_FILE) throw new AppError("too_large", `«${f.name}» завеликий (до 15 МБ)`);
  }
  const client = await ex.query.clients.findFirst({ where: eq(schema.clients.id, clientId) });
  if (!client || client.deletedAt) throw notFound("Клієнта");
  const [r] = await ex.insert(schema.clientReviews).values({ clientId, dealId: input.dealId, text, authorUserId: actor.userId }).returning();
  const sensitive = !!process.env.FILES_ENCRYPTION_KEY;
  for (const f of input.files) {
    const ext = (f.type.split("/")[1] ?? "bin").replace("jpeg", "jpg");
    const key = await storage().put(f.data, { ext, sensitive });
    await ex.insert(schema.clientReviewFiles).values({ reviewId: r!.id, storageKey: key, mime: f.type, fileName: f.name.slice(0, 200), sizeBytes: f.data.length });
  }
  await audit(ex, actor, "review.add", "client", clientId, { reviewId: r!.id, files: input.files.length });
  return r!;
}

/** Чий відгук - для перевірки прав */
export async function reviewInfo(ex: Executor, id: string) {
  const r = await ex.query.clientReviews.findFirst({ where: eq(schema.clientReviews.id, id) });
  if (!r || r.deletedAt) throw notFound("Відгук");
  return r;
}

export async function deleteReview(ex: Executor, actor: Actor, id: string) {
  const r = await reviewInfo(ex, id);
  await ex.update(schema.clientReviews).set({ deletedAt: new Date() }).where(eq(schema.clientReviews.id, id));
  await audit(ex, actor, "review.delete", "client", r.clientId, { reviewId: id });
  return { ok: true };
}

/** allow - перевірка прав на людину до читання самого файлу */
export async function reviewFile(ex: Executor, fileId: string, allow: (clientId: string) => Promise<unknown>) {
  const [row] = await ex.select({ f: schema.clientReviewFiles, clientId: schema.clientReviews.clientId, deleted: schema.clientReviews.deletedAt }).from(schema.clientReviewFiles)
    .innerJoin(schema.clientReviews, eq(schema.clientReviews.id, schema.clientReviewFiles.reviewId))
    .where(eq(schema.clientReviewFiles.id, fileId)).limit(1);
  if (!row || row.deleted) throw notFound("Файл");
  await allow(row.clientId);
  return { data: await storage().get(row.f.storageKey), mime: row.f.mime, name: row.f.fileName };
}
