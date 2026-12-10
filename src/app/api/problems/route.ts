import type { NextRequest } from "next/server";
import { db } from "../../../db/client";
import { getProblems } from "../../../domain/problems";
import { handle, requireUser } from "../../../server/http";

export const GET = handle(async (req: NextRequest) => {
  await requireUser(req, "settings", "view");
  return getProblems(db);
});
