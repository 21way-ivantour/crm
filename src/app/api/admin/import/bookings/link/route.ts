import type { NextRequest } from "next/server";
import { z } from "zod";
import { runBookingSheet, saveSheetLink, sheetStatus } from "../../../../../../domain/bookingSheet";
import { AppError } from "../../../../../../lib/errors";
import { actorOf, body, handle, requireUser } from "../../../../../../server/http";

/** Посилання на Google Таблицю броней (запис 151): зберегти і одразу забрати дані */
export const POST = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "settings", "edit");
  const b = await body(req, z.object({ link: z.string().trim().max(500).nullable() }));
  await saveSheetLink(actorOf(u, req), b.link || null);
  if (b.link) await runBookingSheet(true).catch((e) => { throw new AppError("sheet", (e as Error).message); });
  return sheetStatus();
});
