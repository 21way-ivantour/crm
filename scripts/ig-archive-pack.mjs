#!/usr/bin/env node
/**
 * Пакує переписку з архіву Instagram («Завантажити інформацію», формат JSON) в один файл для імпорту в CRM (запис 42).
 * Бере лише текст повідомлень, посилання на пересланні пости/історії і позначки про медіа; самі фото й відео не беремо.
 * Запуск: node ig-archive-pack.mjs <папка архіву> <файл.json.gz>
 */
import { readdirSync, readFileSync, existsSync, writeFileSync, statSync } from "node:fs";
import { join, basename } from "node:path";
import { gzipSync } from "node:zlib";

const [root, out] = process.argv.slice(2);
if (!root || !out) { console.error("node ig-archive-pack.mjs <папка архіву> <файл.json.gz>"); process.exit(1); }
// Instagram пише UTF-8 як latin1-послідовності (Ð\u009a...) - повертаємо нормальний текст
const fix = (s) => (typeof s === "string" ? Buffer.from(s, "latin1").toString("utf8") : s);
const base = join(root, "your_instagram_activity", "messages");
const threads = [];
const senders = new Map();
for (const box of ["inbox", "message_requests", "hidden_threads"]) {
  const dir = join(base, box);
  if (!existsSync(dir)) continue;
  for (const folder of readdirSync(dir)) {
    const p = join(dir, folder);
    if (!statSync(p).isDirectory()) continue;
    const files = readdirSync(p).filter((f) => /^message_\d+\.json$/.test(f));
    if (!files.length) continue;
    let title = null, participants = [], messages = [];
    for (const f of files) {
      const j = JSON.parse(readFileSync(join(p, f), "utf8"));
      title = fix(j.title) ?? title;
      if (j.participants?.length) participants = j.participants.map((x) => fix(x.name));
      for (const m of j.messages ?? []) {
        const media = [];
        if (m.photos?.length) media.push("photo");
        if (m.videos?.length) media.push("video");
        if (m.audio_files?.length) media.push("audio");
        if (m.gifs?.length) media.push("gif");
        if (m.files?.length) media.push("file");
        if (m.sticker) media.push("sticker");
        const sender = fix(m.sender_name);
        messages.push({
          s: sender, t: m.timestamp_ms, c: fix(m.content) ?? null,
          ...(m.share?.link ? { l: m.share.link } : {}), ...(m.share?.share_text ? { st: fix(m.share.share_text) } : {}),
          ...(media.length ? { m: media } : {}),
          ...(m.reactions?.length ? { r: m.reactions.map((r) => ({ e: fix(r.reaction), a: fix(r.actor) })) } : {}),
        });
      }
    }
    for (const n of new Set(messages.map((m) => m.s))) senders.set(n, (senders.get(n) ?? 0) + 1);
    const mm = folder.match(/^(.*)_(\d{6,})$/);
    messages.sort((a, b) => a.t - b.t);
    threads.push({ box, folder, threadId: mm ? mm[2] : folder, username: mm && mm[1] ? mm[1] : null, title, participants, messages });
  }
}
// Власник акаунта - той, хто пише в найбільшій кількості розмов
const owner = [...senders.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
const account = basename(root).match(/^instagram-(.+?)-\d{4}-\d{2}-\d{2}/)?.[1] ?? null;
const data = { format: "ig-archive-v1", account, owner, packedAt: new Date().toISOString(), threads };
writeFileSync(out, gzipSync(Buffer.from(JSON.stringify(data))));
const msgs = threads.reduce((n, t) => n + t.messages.length, 0);
console.log(JSON.stringify({ account, owner, threads: threads.length, messages: msgs, bytes: statSync(out).size }));
