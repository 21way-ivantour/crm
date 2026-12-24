/**
 * Обрані (запис 147): менеджер ставить зірочку на людині, щоб не загубити її, і знімає, коли вже не треба.
 * Зірочки особисті: кожен бачить лише свої.
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import { schema, type Executor } from "../db/client";
import type { Permissions } from "../lib/permissions";
import { clientScope } from "./access";

type User = { id: string; permissions: Permissions };
export type StarRow = {
  clientId: string; dealId: string | null; name: string; avatar: string | null; stage: string | null; about: string | null; unread: number;
  text: string | null; dir: "in" | "out" | null; platform: string | null; at: string | null;
};

export async function setStar(ex: Executor, userId: string, clientId: string, on: boolean) {
  const S = schema.clientStars;
  if (on) await ex.insert(S).values({ userId, clientId }).onConflictDoNothing();
  else await ex.delete(S).where(and(eq(S.userId, userId), eq(S.clientId, clientId)));
  return { starred: on };
}

export async function isStarred(ex: Executor, userId: string, clientId: string) {
  const S = schema.clientStars;
  return (await ex.select({ id: S.clientId }).from(S).where(and(eq(S.userId, userId), eq(S.clientId, clientId))).limit(1)).length > 0;
}

/** Обрані користувача: відкрита угода (якщо немає - остання) і останнє повідомлення; хто писав нещодавно - вище */
export async function listStars(ex: Executor, user: User): Promise<StarRow[]> {
  const scope = await clientScope(ex, user);
  const ch = user.permissions.channels;
  const channel = ch === "*" ? sql`` : ch.length ? sql`and cv.channel_account_id in (${sql.join(ch.map((c) => sql`${c}::uuid`), sql`, `)})` : sql`and false`;
  return await ex.execute(sql`
    select clients.id as "clientId", d.id as "dealId", clients.display_name as name, clients.avatar_url as avatar, d.stage, coalesce(d.departure, d.direction) as about,
      coalesce(d.unread_count, 0)::int as unread, lm.text, lm.dir, lm.platform, lm.at
    from client_stars cs join clients on clients.id = cs.client_id
    left join lateral (
      select x.id, x.unread_count, s.name as stage, dep.title as departure, dir.name as direction from deals x join stages s on s.id = x.stage_id
        left join departures dep on dep.id = x.departure_id left join directions dir on dir.id = x.direction_id
      where x.client_id = clients.id and x.deleted_at is null order by (x.status = 'open') desc, x.last_activity_at desc limit 1
    ) d on true
    left join lateral (
      select coalesce(nullif(left(m.text, 220), ''), 'Вкладення') as text, m.direction::text as dir, ca.platform::text as platform, m.sent_at as at from messages m
        join conversations cv on cv.id = m.conversation_id ${channel} join channel_accounts ca on ca.id = cv.channel_account_id
      where m.client_id = clients.id and m.deleted_at is null and (m.meta->>'dupOf') is null and coalesce(m.meta->>'type', '') <> 'reaction' order by m.sent_at desc limit 1
    ) lm on true
    where ${and(sql`cs.user_id = ${user.id}`, isNull(schema.clients.deletedAt), scope ?? undefined)}
    order by lm.at desc nulls last, cs.created_at desc limit 500`) as unknown as StarRow[];
}
