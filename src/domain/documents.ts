/**
 * Документи клієнта (запис 101): фото паспорта, договір, квитки, страховка, віза.
 * Файли зберігаються в сховищі CRM і привʼязані до людини (і угоди, з якої завантажені).
 * Шифруються ключем FILES_ENCRYPTION_KEY, як паспортні дані. Видалення - мʼяке.
 */
import { and, desc, eq, isNull } from "drizzle-orm";
import { schema, type Executor } from "../db/client";
import { AppError, notFound } from "../lib/errors";
import { storage } from "../lib/storage";
import { audit, type Actor } from "./audit";

export const DOC_CATEGORIES = ["Паспорт", "Договір", "Квитки", "Віза", "Страховка", "Інше"] as const;
export const DOC_MAX_FILE = 20 * 1024 * 1024;
const ALLOWED = /^(image\/(png|jpe?g|webp|gif|heic|heif)|application\/pdf|application\/msword|application\/vnd\.openxmlformats-officedocument\.(wordprocessingml\.document|spreadsheetml\.sheet)|application\/vnd\.ms-excel)$/i;

export type DocFileIn = { data: Buffer; name: string; type: string };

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
      clientId, dealId: input.dealId, category, storageKey: key, mime: f.type, fileName: f.name.slice(0, 200), sizeBytes: f.data.length, uploadedByUserId: actor.userId,
    }).returning();
    ids.push(d!.id);
  }
  await audit(ex, actor, "document.add", "client", clientId, { category, files: ids.length });
  return { ids };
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
