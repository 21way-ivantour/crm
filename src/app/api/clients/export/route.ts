import type { NextRequest } from "next/server";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { db, schema } from "../../../../db/client";
import { clientScope } from "../../../../domain/access";
import { audit } from "../../../../domain/audit";
import { clientFilterConds, parseFilter } from "../../../../domain/filters";
import { maskClient } from "../../../../lib/permissions";
import { actorOf, handle, qp, requireUser } from "../../../../server/http";

/** Імʼя клієнт задає сам, тому «=…» на початку Excel міг би виконати як формулу - додаємо апостроф */
const cell = (v: unknown) => `"${String(v ?? "").replace(/^([=\t\r])/, "'$1").replace(/"/g, '""')}"`;

/** Вивантаження списку клієнтів (кластера) у CSV. Право «Вивантаження» в розділі «Клієнти», запис у журнал */
export const GET = handle(async (req: NextRequest) => {
  const u = await requireUser(req, "clients", "export");
  const f = parseFilter(qp(req, "f"));
  const scope = await clientScope(db, u);
  const rows = await db.select().from(schema.clients)
    .where(and(scope ?? undefined, isNull(schema.clients.deletedAt), isNull(schema.clients.mergedIntoId), ...clientFilterConds(f, { customersDefault: !qp(req, "cluster") }))).orderBy(desc(schema.clients.lastActivityAt)).limit(20000);
  const ids = rows.map((r) => r.id);
  const idents = ids.length ? await db.select({ clientId: schema.channelIdentities.clientId, username: schema.channelIdentities.username, platform: schema.channelAccounts.platform })
    .from(schema.channelIdentities).innerJoin(schema.channelAccounts, eq(schema.channelAccounts.id, schema.channelIdentities.channelAccountId))
    .where(inArray(schema.channelIdentities.clientId, ids)) : [];
  const nick = (id: string, p: string) => idents.filter((i) => i.clientId === id && i.platform === p && i.username).map((i) => "@" + i.username).join(" ");
  const lines = [["Імʼя", "Телефон", "Email", "Instagram", "Telegram", "День народження", "Перший контакт"].map(cell).join(";")];
  for (const raw of rows) {
    const c = maskClient(u.permissions, raw);
    lines.push([c.displayName, c.primaryPhone, c.primaryEmail, nick(c.id, "instagram"), nick(c.id, "telegram"), c.birthDate, c.firstTouchAt?.toISOString().slice(0, 10)].map(cell).join(";"));
  }
  await audit(db, actorOf(u, req), "clients.export", "clients", undefined, { count: rows.length, filter: f, cluster: qp(req, "cluster") ?? null });
  return new Response("\uFEFF" + lines.join("\r\n"), {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="clients-${new Date().toISOString().slice(0, 10)}.csv"` },
  });
});
