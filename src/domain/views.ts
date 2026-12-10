/** Збережені фільтри (види) списків: особисті або спільні для ролі */
import { and, eq, isNull, or } from "drizzle-orm";
import { schema, type Executor } from "../db/client";
import { forbidden, notFound } from "../lib/errors";

export async function listViews(ex: Executor, user: { id: string; roleId: string }, entity: string) {
  return ex.select().from(schema.savedViews).where(and(eq(schema.savedViews.entity, entity),
    or(eq(schema.savedViews.ownerUserId, user.id), eq(schema.savedViews.roleId, user.roleId), and(isNull(schema.savedViews.ownerUserId), isNull(schema.savedViews.roleId)))));
}

export async function saveView(ex: Executor, user: { id: string }, v: { entity: string; name: string; filters: object; sort?: object; roleId?: string | null }) {
  const [r] = await ex.insert(schema.savedViews).values({ ownerUserId: v.roleId ? null : user.id, roleId: v.roleId ?? null, entity: v.entity, name: v.name, filters: v.filters, sort: v.sort ?? {} }).returning();
  return r!;
}

export async function deleteView(ex: Executor, user: { id: string; isAdmin: boolean }, id: string) {
  const v = await ex.query.savedViews.findFirst({ where: eq(schema.savedViews.id, id) });
  if (!v) throw notFound("Вид");
  if (v.ownerUserId !== user.id && !user.isAdmin) throw forbidden();
  await ex.delete(schema.savedViews).where(eq(schema.savedViews.id, id));
}
