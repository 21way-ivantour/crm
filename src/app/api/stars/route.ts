import type { NextRequest } from "next/server";
import { db } from "../../../db/client";
import { listStars } from "../../../domain/stars";
import { handle, requireUser } from "../../../server/http";

/** Мої обрані (запис 147) */
export const GET = handle(async (req: NextRequest) => listStars(db, await requireUser(req, "clients", "view")));
