/** Повідомлення для екрана: вкладення (і чи збережено їх у документи) та цитата, на яку відповіли (запис 151) */
import { inArray, sql } from "drizzle-orm";
import { schema, type Executor } from "../db/client";

type Msg = typeof schema.messages.$inferSelect;
export type Quote = { id: string; direction: "in" | "out"; text: string | null; kind: string | null };

export async function withExtras<T extends Msg>(ex: Executor, msgs: T[]) {
  if (!msgs.length) return [];
  const ids = msgs.map((m) => m.id);
  const atts = await ex.select({
    id: schema.attachments.id, messageId: schema.attachments.messageId, kind: schema.attachments.kind, fileName: schema.attachments.fileName, status: schema.attachments.status, mime: schema.attachments.mime,
    // Імʼя таблиці словами: для однієї таблиці drizzle пише просто "id", і підзапит узяв би id документа
    docCategory: sql<string | null>`(select d.category from client_documents d where d.source_attachment_id = attachments.id and d.deleted_at is null limit 1)`,
  }).from(schema.attachments).where(inArray(schema.attachments.messageId, ids));
  const quotes = await quotesOf(ex, msgs);
  return msgs.map((m) => ({
    ...m, attachments: atts.filter((a) => a.messageId === m.id),
    replyTo: m.replyToExternalId ? quotes.get(`${m.conversationId}|${m.replyToExternalId}`) ?? null : null,
  }));
}

/** ID повідомлень у різних месенджерах повторюються (у Telegram це номер у чаті), тому шукаємо лише в тій самій розмові */
async function quotesOf(ex: Executor, msgs: Msg[]) {
  const out = new Map<string, Quote>();
  const refs = msgs.filter((m) => m.replyToExternalId);
  if (!refs.length) return out;
  const list = (v: string[]) => sql.join([...new Set(v)].map((x) => sql`${x}`), sql`, `);
  const convs = list(refs.map((m) => m.conversationId)), exts = list(refs.map((m) => m.replyToExternalId!));
  const rows = await ex.execute(sql`select m.id, m.conversation_id, m.external_id, m.meta->>'platformMessageId' as pmid, m.meta->>'twinId' as twin, m.direction, m.text,
      (select a.kind from attachments a where a.message_id = m.id limit 1) as kind
    from messages m where m.conversation_id in (${convs}) and (m.external_id in (${exts}) or m.meta->>'platformMessageId' in (${exts}) or m.meta->>'twinId' in (${exts}))
    order by (m.meta->>'dupOf' is null)`) as unknown as { id: string; conversation_id: string; external_id: string; pmid: string | null; twin: string | null; direction: "in" | "out"; text: string | null; kind: string | null }[];
  for (const r of rows) {
    const q = { id: r.id, direction: r.direction, text: r.text, kind: r.kind };
    for (const ref of [r.external_id, r.pmid, r.twin]) if (ref) out.set(`${r.conversation_id}|${ref}`, q);
  }
  return out;
}
