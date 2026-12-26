import type { NextRequest } from "next/server";
import { db } from "../../../db/client";
import { clientScope } from "../../../domain/access";
import { globalSearch } from "../../../domain/search";
import { can, maskClient } from "../../../lib/permissions";
import { handle, qp, requireUser } from "../../../server/http";

/** Пошук угорі сторінки (запис 151): ?q= */
export const GET = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "clients", "view");
  const r = await globalSearch(db, qp(req, "q") ?? "", await clientScope(db, u), { departures: can(u.permissions, "departures", "view") });
  return { ...r, clients: r.clients.map((c) => maskClient(u.permissions, c)) };
});
