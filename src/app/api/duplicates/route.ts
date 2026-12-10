import type { NextRequest } from "next/server";
import { db } from "../../../db/client";
import { listDuplicateSuggestions } from "../../../domain/clients";
import { handle, qp, requireUser } from "../../../server/http";

export const GET = handle(async (req: NextRequest) => {
  await requireUser(req, "clients", "edit");
  return listDuplicateSuggestions(db, 100, qp(req, "clientId") ?? undefined);
});
