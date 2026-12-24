import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../../db/client";
import { assertClientAccess } from "../../../../domain/access";
import { getClientCard, updateClient } from "../../../../domain/clients";
import { isStarred } from "../../../../domain/stars";
import { readPassport } from "../../../../domain/workspace";
import { canSee, maskClient } from "../../../../lib/permissions";
import { actorOf, body, handle, requireUser, type Ctx } from "../../../../server/http";

export const GET = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "clients", "view");
  const card = await getClientCard(db, await assertClientAccess(db, u, (await ctx.params).id));
  const canContacts = u.permissions.sensitive.contacts === true;
  const { passportEnc, ...customFields } = (card.client.customFields as Record<string, unknown>) ?? {};
  const passport = canSee(u.permissions, "passport") ? readPassport({ passportEnc }) : null;
  return {
    ...card, client: { ...maskClient(u.permissions, card.client), customFields },
    starred: await isStarred(db, u.id, card.client.id),
    contacts: canContacts ? card.contacts : [], passport, hasPassport: !!passportEnc,
  };
});

const fields = z.object({
  displayName: z.string().min(1).optional(), firstName: z.string().nullish(), lastName: z.string().nullish(),
  birthDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(), notes: z.string().nullish(),
  responsibleUserId: z.string().uuid().nullish(), country: z.string().max(80).nullish(), customFields: z.record(z.string(), z.unknown()).optional(),
});

/** expected - значення полів до редагування; якщо їх змінив хтось інший - 409 і нічого не зберігається */
export const PATCH = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "clients", "edit");
  const b = await body(req, z.object({ patch: fields, expected: fields.partial().optional() }));
  const id = await assertClientAccess(db, u, (await ctx.params).id);
  return db.transaction((tx) => updateClient(tx, actorOf(u, req), id, b.patch, b.expected));
});
