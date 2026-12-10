import type { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "../../../db/client";
import { listViews, saveView } from "../../../domain/views";
import { forbidden } from "../../../lib/errors";
import { body, handle, qp, requireUser } from "../../../server/http";

export const GET = handle(async (req: NextRequest) => {
  const u = await requireUser(req);
  return listViews(db, u, qp(req, "entity") ?? "deals");
});

export const POST = handle(async (req: NextRequest) => {
  const u = await requireUser(req);
  const b = await body(req, z.object({
    entity: z.enum(["deals", "clients", "inbox", "tasks"]), name: z.string().min(1), filters: z.record(z.string(), z.unknown()),
    sort: z.record(z.string(), z.unknown()).optional(), roleId: z.string().uuid().nullish(),
  }));
  if (b.roleId && u.roleCode !== "admin") throw forbidden();
  return saveView(db, u, b);
});
