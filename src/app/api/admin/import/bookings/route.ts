import type { NextRequest } from "next/server";
import { db } from "../../../../../db/client";
import { importBookingSheet, readWorkbook } from "../../../../../domain/bookings";
import { autoLinkClients } from "../../../../../domain/autolink";
import { AppError } from "../../../../../lib/errors";
import { actorOf, handle, requireUser } from "../../../../../server/http";

/** Імпорт таблиці «Бронювання та оплати» (записи 53-54): .xlsx з Google Таблиць (Файл → Завантажити → Microsoft Excel) */
export const POST = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "settings", "edit");
  const form = await req.formData();
  const file = form.get("file");
  if (!(file instanceof Blob)) throw new AppError("bad_request", "Не вибрано файл таблиці");
  let sheets;
  try { sheets = await readWorkbook(Buffer.from(await file.arrayBuffer())); } catch (e) { throw new AppError("bad_request", `Не вдалося прочитати .xlsx: ${(e as Error).message.slice(0, 160)}`); }
  const actor = actorOf(u, req);
  const res = await db.transaction((tx) => importBookingSheet(tx, actor, sheets), { isolationLevel: "read committed" });
  // Після імпорту одразу звʼязуємо людей з таблиці з їхніми переписками (запис 62)
  const link = await autoLinkClients(db).catch(() => ({ merged: 0, skipped: 0 }));
  return { ok: true, ...res, linked: link.merged };
});
