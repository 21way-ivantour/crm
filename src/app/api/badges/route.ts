import type { NextRequest } from "next/server";
import { and, eq, lt, sql } from "drizzle-orm";
import { db, schema } from "../../../db/client";
import { getProblems } from "../../../domain/problems";
import { scopeConds } from "../../../domain/deals";
import { askedCount } from "../../../domain/today";
import { can } from "../../../lib/permissions";
import { handle, requireUser } from "../../../server/http";

/** Кількість проблем рахується важко (багато перевірок) - кешуємо на хвилину для всіх користувачів */
let problemsCache: { at: number; n: number } | null = null;
async function problemsCount() {
  if (problemsCache && Date.now() - problemsCache.at < 60_000) return problemsCache.n;
  const n = (await getProblems(db)).filter((p) => p.severity !== "low").length;
  problemsCache = { at: Date.now(), n };
  return n;
}

/** Лічильники для меню: хто чекає відповіді, непрочитані діалоги, мої прострочені/сьогоднішні задачі, проблеми */
export const GET = handle(async (req: NextRequest) => {
  const u = await requireUser(req);
  const out: Record<string, number> = {};
  if (can(u.permissions, "deals", "view")) {
    // Угоди з непрочитаними повідомленнями (у межах прав користувача)
    const r = await db.select({ n: sql<number>`count(*)::int` }).from(schema.deals)
      .where(and(sql`${schema.deals.unreadCount} > 0 and ${schema.deals.deletedAt} is null and ${schema.deals.status} = 'open'
        and not exists (select 1 from clients c where c.id = ${schema.deals.clientId} and c.excluded_at is not null)`, ...(await scopeConds(db, u))));
    out.deals = r[0]?.n ?? 0;
    out.today = await askedCount(db, u);
  }
  if (can(u.permissions, "tasks", "view")) {
    const r = await db.select({ n: sql<number>`count(*)::int` }).from(schema.tasks)
      .where(and(eq(schema.tasks.assigneeUserId, u.id), eq(schema.tasks.status, "open"), lt(schema.tasks.dueAt, new Date(Date.now() + 86400000))));
    out.tasks = r[0]?.n ?? 0;
  }
  if (can(u.permissions, "settings", "view")) {
    out.problems = await problemsCount();
  }
  return out;
});
