import type { NextRequest } from "next/server";
import { db } from "../../../db/client";
import { listInbox } from "../../../domain/inbox";
import { handle, qDate, qp, requireUser } from "../../../server/http";

export const GET = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "chats", "view");
  return listInbox(db, u, {
    platform: qp(req, "platform"), accountId: qp(req, "accountId"), unreadOnly: qp(req, "unread") === "1", mine: qp(req, "mine") === "1",
    kind: qp(req, "kind") as "direct" | "group" | undefined, before: qDate(req, "before"), limit: Number(qp(req, "limit") ?? 50),
    excluded: (qp(req, "excluded") as "only" | "all" | undefined) ?? "hide",
  });
});
