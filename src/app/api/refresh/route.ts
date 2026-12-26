import type { NextRequest } from "next/server";
import { refreshStatus, requestRefresh } from "../../../domain/refresh";
import { handle, requireUser } from "../../../server/http";

/** Кнопка «Оновити дані» (запис 151): GET - стан, POST - оновити всі підключення зараз */
export const GET = handle(async (req: NextRequest) => { await requireUser(req); return refreshStatus(); });
export const POST = handle(async (req: NextRequest) => { const u = await requireUser(req); return requestRefresh(u.fullName); });
