import type { NextRequest } from "next/server";
import { and, desc, eq, sql } from "drizzle-orm";
import { db, schema } from "../../../../../db/client";
import { assertClientAccess } from "../../../../../domain/access";
import { handle, requireUser, type Ctx } from "../../../../../server/http";

/** Коментарі клієнта з постами, під якими їх лишили (запис 118) - для джерела угоди */
export const GET = handle(async (req: NextRequest, ctx: Ctx<{ id: string }>) => {
  const u = await requireUser(req, "deals", "view");
  const clientId = await assertClientAccess(db, u, (await ctx.params).id);
  return db.select({ id: schema.messages.id, text: schema.messages.text, sentAt: schema.messages.sentAt, meta: schema.messages.meta })
    .from(schema.messages).where(and(eq(schema.messages.clientId, clientId), sql`${schema.messages.meta}->>'type' = 'comment'`))
    .orderBy(desc(schema.messages.sentAt)).limit(20);
});
