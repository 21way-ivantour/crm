import type { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db, schema } from "../../../../../db/client";
import { audit } from "../../../../../domain/audit";
import { archiveJobs, createArchiveJob, parseArchive } from "../../../../../domain/igArchive";
import { AppError } from "../../../../../lib/errors";
import { actorOf, handle, requireUser } from "../../../../../server/http";

/** Імпорт архіву переписок Instagram (запис 42): файл «… переписки для CRM.json.gz» + акаунт, до якого він належить */
export const GET = handle(async (req: NextRequest) => {
  await requireUser(req, "settings", "view");
  return archiveJobs();
});

export const POST = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "settings", "edit");
  const form = await req.formData();
  const file = form.get("file");
  const accountId = String(form.get("accountId") ?? "");
  if (!(file instanceof Blob)) throw new AppError("bad_request", "Не вибрано файл архіву");
  const acc = await db.query.channelAccounts.findFirst({ where: eq(schema.channelAccounts.id, accountId) });
  if (!acc || acc.platform !== "instagram") throw new AppError("bad_request", "Виберіть акаунт Instagram, з якого цей архів");
  let parsed;
  try { parsed = parseArchive(Buffer.from(await file.arrayBuffer())); } catch (e) { throw new AppError("bad_request", (e as Error).message.slice(0, 200)); }
  const job = await createArchiveJob(acc.id, parsed, (file as File).name ?? null, u.id);
  await audit(db, actorOf(u, req), "integration.ig_archive", "integration", undefined, { account: acc.id, threads: parsed.threads.length });
  return { ok: true, jobId: job.id, threads: parsed.threads.length, archiveAccount: parsed.account };
});
