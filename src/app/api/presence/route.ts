import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../db/client";
import { assertDealAccess } from "../../../domain/access";
import { setPresence, viewersOf } from "../../../domain/presence";
import { body, handle, qp, requireUser } from "../../../server/http";

/** Хто зараз дивиться / пише в угоді (запис 31). Інтерфейс надсилає «я тут» кожні ~5 секунд. */
export const POST = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "deals", "view");
  const b = await body(req, z.object({ dealId: z.string().uuid().nullable(), clientId: z.string().uuid().nullable().optional(), typing: z.boolean().optional() }));
  if (b.dealId) await assertDealAccess(db, u, b.dealId);
  await setPresence(db, u.id, b.dealId, b.clientId ?? null, b.typing ?? false);
  return b.dealId ? viewersOf(db, b.dealId, u.id) : [];
});

export const GET = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "deals", "view");
  const dealId = qp(req, "deal");
  return dealId ? viewersOf(db, await assertDealAccess(db, u, dealId), u.id) : [];
});
