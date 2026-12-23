import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { NextResponse, type NextRequest } from "next/server";
import { db } from "../../../../db/client";
import { audit } from "../../../../domain/audit";
import { BACKUP_DIR, backupState, requestBackup } from "../../../../domain/backup";
import { AppError } from "../../../../lib/errors";
import { actorOf, handle, requireUser } from "../../../../server/http";

/** Завантажити останню нічну копію бази - лише адміністратор: у ній усі дані CRM */
export const GET = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "users", "edit");
  const file = join(BACKUP_DIR, "crm-db.dump");
  const s = await stat(file).catch(() => null);
  if (!s) throw new AppError("no_backup", "Копії ще немає", 404);
  await audit(db, actorOf(u, req), "backup.download", undefined, undefined, { bytes: s.size });
  const day = ((await backupState(db)).okAt ?? s.mtime.toISOString()).slice(0, 10);
  return new NextResponse(Readable.toWeb(createReadStream(file)) as ReadableStream, {
    headers: { "Content-Type": "application/octet-stream", "Content-Length": String(s.size), "Content-Disposition": `attachment; filename="crm-${day}.dump"`, "Cache-Control": "no-store" },
  });
});

/** Зробити копію зараз: контейнер backup побачить прохання протягом хвилини */
export const POST = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "settings", "edit");
  await requestBackup(db, actorOf(u, req));
  return { ok: true };
});
