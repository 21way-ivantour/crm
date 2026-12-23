import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../../../db/client";
import { assertClientAccess } from "../../../../../domain/access";
import { savePassport } from "../../../../../domain/workspace";
import { forbidden } from "../../../../../lib/errors";
import { canSee } from "../../../../../lib/permissions";
import { actorOf, body, handle, requireUser, type Ctx } from "../../../../../server/http";

/** Паспортні дані зберігаються зашифрованими; змінювати - з правом «Паспорти» */
export const PUT = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "clients", "edit");
  if (!canSee(u.permissions, "passport")) throw forbidden();
  const s = z.string().max(200).optional();
  const b = await body(req, z.object({ passport: z.object({ fullNameLatin: s, series: s, number: s, issuedAt: s, validUntil: s, issuedBy: s, nationality: s }).nullable() }));
  const id = await assertClientAccess(db, u, (await ctx.params).id);
  await db.transaction((tx) => savePassport(tx, actorOf(u, req), id, b.passport));
  return { ok: true };
});
