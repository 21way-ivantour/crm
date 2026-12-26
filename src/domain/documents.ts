/**
 * Документи клієнта (запис 101): фото паспорта, договір, квитки, страховка, віза.
 * Файли зберігаються в сховищі CRM і привʼязані до людини (і угоди, з якої завантажені).
 * Шифруються ключем FILES_ENCRYPTION_KEY, як паспортні дані. Видалення - мʼяке.
 */
import { and, desc, eq, isNull } from "drizzle-orm";
import { db, schema, type Executor } from "../db/client";
import { AppError, notFound } from "../lib/errors";
import { storage } from "../lib/storage";
import type { Permissions } from "../lib/permissions";
import { audit, type Actor } from "./audit";
import { attachmentResponse } from "./media";

export const DOC_CATEGORIES = ["Паспорт", "Договір", "Квитки", "Віза", "Страховка", "Інше"] as const;
export const DOC_MAX_FILE = 20 * 1024 * 1024;
const ALLOWED = /^(image\/(png|jpe?g|webp|gif|heic|heif)|application\/pdf|application\/msword|application\/vnd\.openxmlformats-officedocument\.(wordprocessingml\.document|spreadsheetml\.sheet)|application\/vnd\.ms-excel)$/i;

export type DocFileIn = { data: Buffer; name: string; type: string; sourceAttachmentId?: string };

/** Файли з форми завантаження (поле files) */
export async function formFiles(fd: FormData): Promise<DocFileIn[]> {
  const files: DocFileIn[] = [];
  for (const f of fd.getAll("files")) {
    if (!(f instanceof File) || !f.size) continue;
    if (f.size > DOC_MAX_FILE) throw new AppError("too_large", `«${f.name}» завеликий (до 20 МБ)`);
    files.push({ data: Buffer.from(await f.arrayBuffer()), name: f.name || "документ", type: f.type || "application/octet-stream" });
  }
  return files;
}

export async function listDocuments(ex: Executor, clientId: string) {
  const rows = await ex.select({ d: schema.clientDocuments, author: schema.users.fullName }).from(schema.clientDocuments)
    .leftJoin(schema.users, eq(schema.users.id, schema.clientDocuments.uploadedByUserId))
    .where(and(eq(schema.clientDocuments.clientId, clientId), isNull(schema.clientDocuments.deletedAt)))
    .orderBy(desc(schema.clientDocuments.createdAt));
  return rows.map(({ d, author }) => ({
    id: d.id, category: d.category, fileName: d.fileName, mime: d.mime, sizeBytes: d.sizeBytes, dealId: d.dealId, createdAt: d.createdAt, author,
    url: `/api/documents/${d.id}`,
  }));
}

export async function addDocuments(ex: Executor, actor: Actor, clientId: string, input: { category: string; dealId: string | null; files: DocFileIn[] }) {
  if (!input.files.length) throw new AppError("empty", "Оберіть файл");
  if (input.files.length > 10) throw new AppError("too_many", "Не більше 10 файлів за раз");
  const category = (DOC_CATEGORIES as readonly string[]).includes(input.category) ? input.category : "Інше";
  for (const f of input.files) {
    if (!ALLOWED.test(f.type)) throw new AppError("bad_type", `«${f.name}»: можна фото (JPG, PNG, HEIC), PDF, Word або Excel`);
    if (f.data.length > DOC_MAX_FILE) throw new AppError("too_large", `«${f.name}» завеликий (до 20 МБ)`);
  }
  const c = await ex.query.clients.findFirst({ where: eq(schema.clients.id, clientId) });
  if (!c || c.deletedAt) throw notFound("Клієнта");
  const sensitive = !!process.env.FILES_ENCRYPTION_KEY;
  const ids: string[] = [];
  for (const f of input.files) {
    const ext = (f.name.match(/\.([a-z0-9]{2,5})$/i)?.[1] ?? f.type.split("/")[1] ?? "bin").toLowerCase().replace("jpeg", "jpg");
    const key = await storage().put(f.data, { ext, sensitive });
    const [d] = await ex.insert(schema.clientDocuments).values({
      clientId, dealId: input.dealId, category, storageKey: key, mime: f.type, fileName: f.name.slice(0, 200), sizeBytes: f.data.length, uploadedByUserId: actor.userId, sourceAttachmentId: f.sourceAttachmentId ?? null,
    }).returning();
    ids.push(d!.id);
  }
  await audit(ex, actor, "document.add", "client", clientId, { category, files: ids.length });
  return { ids };
}

/**
 * Файл з переписки → документи клієнта (запис 151): беремо його в месенджера, як при показі, і зберігаємо зашифрованим у CRM.
 * Повторне натискання другої копії не створює.
 */
export async function documentFromChat(user: { id: string; permissions: Permissions }, actor: Actor, clientId: string, input: { attachmentId: string; category: string; dealId: string | null }) {
  const a = await db.query.attachments.findFirst({ where: eq(schema.attachments.id, input.attachmentId) });
  const m = a?.messageId ? await db.query.messages.findFirst({ where: eq(schema.messages.id, a.messageId), columns: { clientId: true, sentAt: true } }) : null;
  if (!a || !m || m.clientId !== clientId) throw notFound("Файл");
  const had = await db.query.clientDocuments.findFirst({ where: and(eq(schema.clientDocuments.sourceAttachmentId, a.id), eq(schema.clientDocuments.clientId, clientId), isNull(schema.clientDocuments.deletedAt)) });
  if (had) return { ids: [had.id], category: had.category };
  const res = await attachmentResponse(user, a.id);
  if (!res.ok) throw new AppError("gone", "Месенджер уже не віддає цей файл. Попросіть клієнта надіслати його ще раз", 410);
  const data = Buffer.from(await res.arrayBuffer());
  if (!data.length) throw new AppError("gone", "Месенджер віддав порожній файл", 410);
  const type = docType(res.headers.get("content-type"), a.mime, a.fileName);
  const day = m.sentAt.toLocaleDateString("uk-UA", { timeZone: "Europe/Kyiv" });
  const name = a.fileName ?? `${input.category} з чату ${day}.${EXT[type] ?? "jpg"}`;
  const r = await db.transaction((tx) => addDocuments(tx, actor, clientId, { category: input.category, dealId: input.dealId, files: [{ data, name, type, sourceAttachmentId: a.id }] }));
  return { ids: r.ids, category: input.category };
}
const EXT: Record<string, string> = {
  "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic", "image/gif": "gif", "application/pdf": "pdf", "application/msword": "doc", "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
};
/** Месенджери часто віддають файл без типу: тоді - збережений тип, далі розширення назви */
function docType(header: string | null, mime: string | null, name: string | null) {
  const ext = name?.match(/\.([a-z0-9]{2,5})$/i)?.[1]?.toLowerCase().replace("jpeg", "jpg");
  const clean = (v: string | null) => (v ?? "").split(";")[0]!.trim().toLowerCase();
  return [clean(header), clean(mime), Object.keys(EXT).find((t) => EXT[t] === ext) ?? ""].find((t) => t && !t.endsWith("/octet-stream")) ?? "application/octet-stream";
}

export async function deleteDocument(ex: Executor, actor: Actor, id: string) {
  const d = await ex.query.clientDocuments.findFirst({ where: eq(schema.clientDocuments.id, id) });
  if (!d || d.deletedAt) throw notFound("Документ");
  await ex.update(schema.clientDocuments).set({ deletedAt: new Date() }).where(eq(schema.clientDocuments.id, id));
  await audit(ex, actor, "document.delete", "client", d.clientId, { documentId: id, category: d.category });
  return { ok: true };
}

/** Чий документ і якої категорії - для перевірки прав до читання файлу */
export async function documentInfo(ex: Executor, id: string) {
  const d = await ex.query.clientDocuments.findFirst({ where: eq(schema.clientDocuments.id, id) });
  if (!d || d.deletedAt) throw notFound("Документ");
  return d;
}

export async function documentFile(ex: Executor, id: string) {
  const d = await documentInfo(ex, id);
  return { data: await storage().get(d.storageKey), mime: d.mime, name: d.fileName };
}
