import type { NextRequest } from "next/server";
import { db } from "../../../../db/client";
import { listDeletedDeals } from "../../../../domain/deals";
import { handle, requireUser } from "../../../../server/http";

export const GET = handle(async (req: NextRequest) => {
  await requireUser(req, "users", "edit");
  return listDeletedDeals(db);
});
