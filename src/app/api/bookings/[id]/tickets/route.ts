import type { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db, schema } from "../../../../../db/client";
import { assertBookingAccess } from "../../../../../domain/access";
import { addDocuments, formFiles } from "../../../../../domain/documents";
import { notFound } from "../../../../../lib/errors";
import { actorOf, handle, requireUser, type Ctx } from "../../../../../server/http";

/** Квиток або скриншот маршруту учасника (запис 146): multipart files. Лягає в документи людини, категорія «Квитки» */
export const POST = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "bookings", "edit");
  const id = await assertBookingAccess(db, u, (await ctx.params).id);
  const b = await db.query.bookings.findFirst({ where: eq(schema.bookings.id, id), columns: { clientId: true, dealId: true } });
  if (!b) throw notFound("Бронь");
  const files = await formFiles(await req.formData());
  return db.transaction((tx) => addDocuments(tx, actorOf(u, req), b.clientId, { category: "Квитки", dealId: b.dealId, files }));
});
