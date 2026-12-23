/**
 * Імпорт архіву переписок Instagram (запис 42, 58): файл, який готує scripts/ig-archive-pack.mjs з «Завантажити інформацію».
 * Беремо все без відбору: усі розмови (вхідні, запити, приховані), групи, усі повідомлення. Медіа не зберігаємо -
 * лише позначку «Фото/Відео з архіву» і посилання на пересланий пост.
 * Склейка: назва папки розмови - нік або транслітероване імʼя. Якщо це нік і в акаунті вже є чат з таким ніком, повідомлення лягають
 * у нього (дублікати відсіюються за текстом і часом). Інакше - нова особа «з архіву»; звʼязок з живим чатом далі шукає archiveLinks.
 * Угод з архіву не створюємо: минула переписка лише зберігається; клієнти шукаються в «Клієнти».
 */
import { gunzipSync } from "node:zlib";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { db, schema } from "../db/client";
import type { ContactInfo, MessageEvent } from "../connectors/types";
import { looksLikeName, nickKey } from "./igNick";
import { applyEvent } from "./ingest";

export type ArchiveMsg = { s: string | null; t: number; c: string | null; l?: string; st?: string; m?: string[]; r?: { e: string; a: string }[] };
export type ArchiveThread = { box: string; folder: string; threadId: string; username: string | null; title: string | null; participants: string[]; messages: ArchiveMsg[] };
export type ArchiveFile = { format: string; account: string | null; owner: string | null; threads: ArchiveThread[] };

export function parseArchive(buf: Buffer): ArchiveFile {
  const raw = buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf) : buf;
  const d = JSON.parse(raw.toString("utf8")) as ArchiveFile;
  if (d?.format !== "ig-archive-v1" || !Array.isArray(d.threads)) throw new Error("Це не файл архіву для CRM (його готує скрипт пакування архіву Instagram)");
  return d;
}

export async function createArchiveJob(channelAccountId: string, file: ArchiveFile, fileName: string | null, userId: string | null) {
  const [job] = await db.insert(schema.importJobs).values({
    kind: "ig_archive", channelAccountId, ownerName: file.owner, fileName, total: file.threads.length, startedByUserId: userId,
  }).returning();
  for (let i = 0; i < file.threads.length; i += 200) {
    await db.insert(schema.importItems).values(file.threads.slice(i, i + 200).map((t) => ({ jobId: job!.id, data: t })));
  }
  return job!;
}

function shareMeta(link: string | undefined) {
  if (!link) return {};
  if (/\/stories\//.test(link)) return { story: "reply", shareUrl: link };
  if (/\/reels?\//.test(link)) return { share: "reel", shareUrl: link };
  if (/instagram\.com\//.test(link)) return { share: "post", shareUrl: link };
  return { shareUrl: link };
}

/** Одна розмова архіву */
export async function importThread(job: typeof schema.importJobs.$inferSelect, account: typeof schema.channelAccounts.$inferSelect, t: ArchiveThread) {
  const owner = job.ownerName;
  const others = t.participants.filter((p) => p !== owner);
  const group = others.length > 1;
  let convExt = `archive:${t.threadId}`;
  let contact: ContactInfo | null = null;
  let matched = false;
  if (!group) {
    const name = others[0] && others[0] !== "Користувач Instagram" ? others[0] : t.title ?? null;
    const n = looksLikeName(t.username, name) ? "" : nickKey(t.username);
    const live = n ? await db.select({ i: schema.channelIdentities, c: schema.conversations }).from(schema.channelIdentities)
      .leftJoin(schema.conversations, and(eq(schema.conversations.identityId, schema.channelIdentities.id), eq(schema.conversations.channelAccountId, account.id)))
      .where(and(eq(schema.channelIdentities.channelAccountId, account.id), sql`regexp_replace(lower(coalesce(${schema.channelIdentities.username}, '')), '[^a-z0-9]', '', 'g') = ${n}`,
        sql`${schema.channelIdentities.externalUserId} !~ '^(archive|kommo):'`)) : [];
    const found = new Set(live.map((r) => r.i.id)).size === 1 ? live.find((r) => r.c && !r.c.mergedIntoId) ?? live[0] : undefined;
    if (found) {
      matched = true;
      contact = { externalUserId: found.i.externalUserId };
      if (found.c) convExt = found.c.externalId;
    } else {
      contact = { externalUserId: `archive:${t.threadId}`, displayName: name ?? t.username };
    }
  }
  let count = 0;
  await db.transaction(async (tx) => {
    for (let i = 0; i < t.messages.length; i++) {
      const m = t.messages[i]!;
      const text = m.c ?? m.st ?? null;
      if (!text && !m.l && !m.m?.length) continue;
      const out = !!owner && m.s === owner;
      const reactions: Record<string, string> = {};
      for (const r of m.r ?? []) reactions[r.a === owner ? "us" : "client"] = r.e;
      const ev: MessageEvent = {
        kind: "message", provider: account.provider as MessageEvent["provider"], platform: account.platform as MessageEvent["platform"],
        accountExternalId: account.externalId, accountName: account.name,
        conversationExternalId: convExt, conversationKind: group ? "group" : "direct", groupTitle: group ? t.title : null,
        contact: group ? null : contact,
        history: true,
        message: {
          externalId: `archive:${t.threadId}:${m.t}:${i}`, direction: out ? "out" : "in", senderType: out ? "native_app" : "client",
          senderName: group && !out ? m.s : null,
          text, sentAt: new Date(m.t), attachments: [],
          meta: { archive: true, ...shareMeta(m.l), ...(m.m?.length ? { media: m.m } : {}), ...(Object.keys(reactions).length ? { reactions } : {}) },
        },
        referral: null,
      };
      const r = await applyEvent(tx, ev);
      if (r.status === "done") count++;
    }
    await tx.update(schema.channelIdentities).set({ folderName: t.username })
      .where(and(eq(schema.channelIdentities.channelAccountId, account.id), eq(schema.channelIdentities.externalUserId, `archive:${t.threadId}`)));
    // Розмова лише з архіву - у Zernio її немає, догружати нічого
    await tx.update(schema.conversations).set({ historySyncedAt: new Date() })
      .where(and(eq(schema.conversations.channelAccountId, account.id), eq(schema.conversations.externalId, `archive:${t.threadId}`)));
  });
  return { count, matched };
}

/** Для worker: невеликими порціями */
export async function runArchiveImport(limit = 15) {
  const job = await db.query.importJobs.findFirst({
    where: sql`${schema.importJobs.status} in ('queued','running')`, orderBy: asc(schema.importJobs.createdAt),
  });
  if (!job) return 0;
  const account = await db.query.channelAccounts.findFirst({ where: eq(schema.channelAccounts.id, job.channelAccountId) });
  if (!account) {
    await db.update(schema.importJobs).set({ status: "failed", error: "Акаунт не знайдено", finishedAt: new Date() }).where(eq(schema.importJobs.id, job.id));
    return 0;
  }
  const items = await db.select().from(schema.importItems).where(and(eq(schema.importItems.jobId, job.id), isNull(schema.importItems.doneAt))).limit(limit);
  if (!items.length) {
    await db.update(schema.importJobs).set({ status: "done", finishedAt: new Date() }).where(eq(schema.importJobs.id, job.id));
    return 0;
  }
  let done = 0, msgs = 0, matched = 0;
  for (const it of items) {
    try {
      const r = await importThread(job, account, it.data as ArchiveThread);
      msgs += r.count; if (r.matched) matched++;
      await db.update(schema.importItems).set({ doneAt: new Date() }).where(eq(schema.importItems.id, it.id));
    } catch (e) {
      console.error("Імпорт архіву:", (e as Error).message);
      await db.update(schema.importItems).set({ doneAt: new Date(), error: (e as Error).message.slice(0, 300) }).where(eq(schema.importItems.id, it.id));
    }
    done++;
  }
  await db.update(schema.importJobs).set({
    status: "running", done: sql`${schema.importJobs.done} + ${done}`, messages: sql`${schema.importJobs.messages} + ${msgs}`,
    matched: sql`${schema.importJobs.matched} + ${matched}`,
  }).where(eq(schema.importJobs.id, job.id));
  return done;
}

export async function archiveJobs() {
  return db.select().from(schema.importJobs).orderBy(sql`${schema.importJobs.createdAt} desc`).limit(10);
}
