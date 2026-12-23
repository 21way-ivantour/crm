import type { NextRequest } from "next/server";
import { db } from "../../../db/client";
import { assertClientAccess } from "../../../domain/access";
import { quickReplies, saveQuickReply } from "../../../domain/quickReplies";
import { actorOf, body, handle, qp, requireUser, uuid } from "../../../server/http";
import { quickBody } from "../../../server/schemas";

/** Швидкі відповіді для переписки з людиною: тексти і живі дані заїздів (записи 120, 133) */
export const GET = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "chats", "create");
  const client = qp(req, "client"), deal = qp(req, "deal");
  return quickReplies(db, u, { clientId: client ? await assertClientAccess(db, u, client) : undefined, dealId: deal ? uuid.parse(deal) : undefined });
});

export const POST = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "chats", "create");
  const b = await body(req, quickBody);
  return db.transaction((tx) => saveQuickReply(tx, u, actorOf(u, req), null, b));
});
