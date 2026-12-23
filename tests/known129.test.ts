import { and, eq, isNull, sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { db, schema } from "../src/db/client";
import { SYSTEM } from "../src/domain/audit";
import { archiveSplitDone, linkArchive, resetArchiveQueue, runArchiveSplit } from "../src/domain/archiveLinks";
import { createClient, getClientCard, undoMerge } from "../src/domain/clients";
import { ingest } from "../src/domain/ingest";
import { looksLikeName } from "../src/domain/igNick";
import { clearKommoCache, kommoPeopleStatus, runKommoPeople } from "../src/domain/kommoPeople";
import { runOldMailings } from "../src/domain/mailing";
import { setSecret } from "../src/lib/settings";
import { dealsOf, dealTags, igMessage } from "./helpers";

const DAY = 86400;
const sec = (d: Date) => Math.floor(d.getTime() / 1000);
const alive = () => db.select().from(schema.clients).where(isNull(schema.clients.deletedAt));

type Ev = { id: string; lead: number; talk: number; dir: "in" | "out"; at: number; origin?: string };
/** Мінімальний Kommo: події чатів, розмови, угоди, контакти, воронки, тексти */
function fakeKommo(k: {
  events: Ev[]; talks: { id: number; chat: string; contact: number; lead: number; origin?: string; at: number }[];
  leads: { id: number; contact: number; pipeline: number; status: number; at: number }[];
  contacts: { id: number; name: string; phone?: string }[]; texts?: Record<number, { id: string; type: string; text: string | null; created_at: number; message_type?: string }[]> | "denied";
}) {
  const json = (v: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
  const ids = (q: URLSearchParams, key: string) => q.getAll(key).map(Number);
  vi.stubGlobal("fetch", vi.fn(async (raw: string) => {
    const u = new URL(raw), p = u.pathname.replace("/api/v4", ""), q = u.searchParams;
    const page = Number(q.get("page") ?? 1);
    if (page > 1) return json(null, 204);
    const lead = (l: (typeof k.leads)[number]) => ({ id: l.id, name: "Lead", price: 0, status_id: l.status, pipeline_id: l.pipeline, responsible_user_id: null, created_at: l.at, updated_at: l.at, closed_at: null, _embedded: { contacts: [{ id: l.contact, is_main: true }] } });
    if (p === "/events") {
      const from = Number(q.get("filter[created_at][from]")), to = Number(q.get("filter[created_at][to]"));
      return json({ _embedded: { events: k.events.filter((e) => e.at >= from && e.at <= to).map((e) => ({ id: e.id, type: e.dir === "in" ? "incoming_chat_message" : "outgoing_chat_message", entity_id: e.lead, entity_type: "lead", created_at: e.at,
        value_after: [{ message: { id: `m-${e.id}`, origin: e.origin ?? "instagram_business", talk_id: e.talk } }] })) } });
    }
    if (p === "/talks") return json({ _embedded: { talks: k.talks.filter((t) => ids(q, "filter[talk_id][]").includes(t.id)).map((t) => ({ talk_id: t.id, chat_id: t.chat, contact_id: t.contact, entity_id: t.lead, entity_type: "lead", origin: t.origin ?? "instagram_business", source_id: 77, created_at: t.at })) } });
    const text = p.match(/^\/talks\/(\d+)\/messages$/);
    if (text) return k.texts === "denied" ? json({ title: "Forbidden" }, 403) : json({ _embedded: { messages: k.texts?.[Number(text[1])] ?? [] } });
    if (p === "/leads/pipelines") return json({ _embedded: { pipelines: [
      { id: 11845971, name: "Тур_Грузія", _embedded: { statuses: [{ id: 1, name: "Відправлена програма туру", sort: 1, type: 0 }] } },
      { id: 13876675, name: "WOW_BODY", _embedded: { statuses: [{ id: 2, name: "Нові", sort: 1, type: 0 }] } },
    ] } });
    if (p === "/leads") {
      const pipe = q.get("filter[pipeline_id]"), byId = ids(q, "filter[id][]"), upd = q.get("filter[updated_at][from]");
      return json({ _embedded: { leads: k.leads.filter((l) => (pipe ? l.pipeline === Number(pipe) : upd ? l.at >= Number(upd) : byId.includes(l.id))).map(lead) } });
    }
    if (p === "/contacts") return json({ _embedded: { contacts: k.contacts.filter((c) => ids(q, "filter[id][]").includes(c.id)).map((c) => ({ id: c.id, name: c.name, created_at: 1, custom_fields_values: c.phone ? [{ field_id: 1, field_code: "PHONE", values: [{ value: c.phone }] }] : null })) } });
    return json({});
  }));
}
async function runAll(max = 80) {
  for (let i = 0; i < max; i++) if (!(await runKommoPeople())) return;
  throw new Error("процес не завершився");
}
afterEach(() => { vi.unstubAllGlobals(); clearKommoCache(); resetArchiveQueue(); });

describe("свої контакти з Kommo (запис 129)", () => {
  const old = Math.floor(Date.now() / 1000) - 40 * DAY;

  it("розсилка людині з турової воронки: чат впізнано за секундою, у картці історія Kommo і стара переписка, угода - «Повторне»", async () => {
    await setSecret("KOMMO_TOKEN", "t", null);
    const at = new Date(Math.floor(Date.now() / 1000) * 1000 - 3600_000 + 400);
    await ingest(igMessage({ user: "mira", username: "mira_k", out: true, text: "Вітаю!", at }));
    await ingest(igMessage({ user: "other", username: "other_o", out: true, text: "Вітаю!", at: new Date(at.getTime() + 21_000) }));
    const [clientId, otherId] = await Promise.all(["mira", "other"].map(async (u) => (await db.query.channelIdentities.findFirst({ where: eq(schema.channelIdentities.externalUserId, u) }))!.clientId));
    expect((await dealsOf(clientId!))[0]!.d.inquiryType).toBe("outbound");
    fakeKommo({
      events: [
        { id: "e1", lead: 900, talk: 10, dir: "in", at: old }, { id: "e2", lead: 900, talk: 10, dir: "out", at: old + 60 },
        { id: "e3", lead: 900, talk: 11, dir: "out", at: sec(at) },
      ],
      talks: [{ id: 10, chat: "chat-m", contact: 500, lead: 900, at: old }, { id: 11, chat: "chat-m", contact: 500, lead: 900, at: sec(at) }],
      leads: [{ id: 900, contact: 500, pipeline: 11845971, status: 1, at: old }, { id: 901, contact: 501, pipeline: 11845971, status: 1, at: old }, { id: 902, contact: 502, pipeline: 13876675, status: 2, at: old }],
      contacts: [{ id: 500, name: "Міра Климюк" }, { id: 501, name: "Олег Без Чату", phone: "+380671234567" }, { id: 502, name: "Чужий Проєкт" }],
      texts: { 10: [{ id: "k1", type: "incoming", text: "Добрий день, цікавить Грузія", created_at: old }, { id: "k2", type: "outgoing", text: "Надсилаю програму", created_at: old + 60 }],
        11: [{ id: "k3", type: "outgoing", text: "Вітаю!", created_at: sec(at) }] },
    });
    await runAll();
    const card = await getClientCard(db, clientId!);
    expect(card.client.displayName).toBe("Міра Климюк");
    expect(card.kommo).toEqual([expect.objectContaining({ pipeline: "Тур_Грузія", status: "Відправлена програма туру" })]);
    const [d] = await dealsOf(clientId!);
    expect(d!.d.inquiryType).toBe("repeat");
    expect(await dealTags(d!.d.id)).toEqual(["repeat"]);
    expect((await db.select().from(schema.touchpoints).where(eq(schema.touchpoints.dealId, d!.d.id))).map((t) => t.inquiryType)).toEqual(["repeat"]);
    const msgs = await db.select().from(schema.messages).where(eq(schema.messages.clientId, card.client.id));
    expect(msgs.map((m) => m.text).sort()).toEqual(["Вітаю!", "Добрий день, цікавить Грузія", "Надсилаю програму"].sort());
    // Сусідній чат, якого в Kommo немає, не чіпали
    expect((await getClientCard(db, otherId!)).kommo).toHaveLength(0);
    // Людина з воронки без чату отримала картку без угоди, чужий проєкт - ні
    const names = (await alive()).map((c) => c.displayName);
    expect(names).toContain("Олег Без Чату");
    expect(names).not.toContain("Чужий Проєкт");
    expect(await kommoPeopleStatus(db)).toMatchObject({ stage: "ready", chats_linked: 1, historyDenied: false, error: null, texts_loaded: 2 });
    // Нічого нового - нічого й не робимо
    expect(await runKommoPeople()).toBe(0);
  });

  it("Instagram і Telegram одного контакту Kommo - одна людина; роз'єднане менеджером більше не склеюється", async () => {
    await setSecret("KOMMO_TOKEN", "t", null);
    const base = Math.floor(Date.now() / 1000) - 7200;
    const times = [0, 95, 230].map((s) => new Date((base + s) * 1000));
    for (const [i, t] of times.entries()) {
      await ingest(igMessage({ user: "ig-a", username: "ann_a", text: `ig ${i}`, at: t }));
      await ingest(igMessage({ user: "tg-a", name: "Анна", provider: "unipile", platform: "telegram", account: "tg-1", text: `tg ${i}`, at: new Date(t.getTime() + 7_000) }));
    }
    fakeKommo({
      events: times.flatMap((t, i) => [
        { id: `i${i}`, lead: 1, talk: 1, dir: "in" as const, at: sec(t) }, { id: `t${i}`, lead: 2, talk: 2, dir: "in" as const, at: sec(t) + 7, origin: "tech.widget.e-chat" }]).concat([{ id: "gap", lead: 1, talk: 1, dir: "in", at: base - 3600 }]),
      talks: [{ id: 1, chat: "c-ig", contact: 5, lead: 1, at: base }, { id: 2, chat: "c-tg", contact: 5, lead: 2, origin: "tech.widget.e-chat", at: base }],
      leads: [{ id: 1, contact: 5, pipeline: 11845971, status: 1, at: base }, { id: 2, contact: 5, pipeline: 11845971, status: 1, at: base }],
      contacts: [{ id: 5, name: "Анна Коваль" }], texts: "denied",
    });
    await runAll();
    expect(await alive()).toHaveLength(1);
    expect((await kommoPeopleStatus(db)).historyDenied).toBe(true);
    const [m] = await db.select().from(schema.clientMerges);
    expect(m!.reason).toMatch(/^Автозвʼязка: той самий чат/);
    await undoMerge(db, SYSTEM, m!.id);
    expect(await alive()).toHaveLength(2);
    await db.update(schema.syncState).set({ data: sql`data || '{"liveAt": 0, "linkedAt": 0}'::jsonb` });
    await runAll();
    expect(await alive()).toHaveLength(2);
  });

  it("тексти впізнаного чату приходять, не чекаючи, доки прочитається все минуле Kommo", async () => {
    await setSecret("KOMMO_TOKEN", "t", null);
    const at = new Date((Math.floor(Date.now() / 1000) - 3600) * 1000);
    await ingest(igMessage({ user: "early", username: "early", out: true, text: "Розсилка", at }));
    fakeKommo({
      events: [{ id: "n1", lead: 1, talk: 1, dir: "out", at: sec(at) }, { id: "o1", lead: 1, talk: 1, dir: "in", at: old }],
      talks: [{ id: 1, chat: "c", contact: 1, lead: 1, at: old }], leads: [{ id: 1, contact: 1, pipeline: 11845971, status: 1, at: old }], contacts: [{ id: 1, name: "early" }],
      texts: { 1: [{ id: "t0", type: "incoming", text: "Цікавить Грузія", created_at: old }, { id: "t1", type: "outgoing", text: "Розсилка", created_at: sec(at) }] },
    });
    for (let i = 0; i < 4; i++) await runKommoPeople();
    expect(await kommoPeopleStatus(db)).toMatchObject({ stage: "messages", texts_loaded: 1 });
    await runAll();
    expect(await kommoPeopleStatus(db)).toMatchObject({ stage: "ready", texts_loaded: 1 });
  });

  it("два чати з повідомленнями в ту саму секунду не звʼязуються навмання", async () => {
    await setSecret("KOMMO_TOKEN", "t", null);
    const at = new Date((Math.floor(Date.now() / 1000) - 3600) * 1000);
    for (const u of ["p1", "p2"]) await ingest(igMessage({ user: u, username: u, out: true, text: "Привіт", at }));
    fakeKommo({
      events: [1, 2].map((n) => ({ id: `x${n}`, lead: n, talk: n, dir: "out" as const, at: sec(at) })),
      talks: [1, 2].map((n) => ({ id: n, chat: `c${n}`, contact: n, lead: n, at: sec(at) })),
      leads: [1, 2].map((n) => ({ id: n, contact: n, pipeline: 11845971, status: 1, at: sec(at) })), contacts: [1, 2].map((n) => ({ id: n, name: `Людина Номер${n}` })),
    });
    await runAll();
    expect((await kommoPeopleStatus(db)).chats_linked).toBe(0);
  });
});

describe("архів Instagram: імʼя папки - не нік (запис 129)", () => {
  it("розпізнає транслітероване імʼя і справжній нік", () => {
    expect(looksLikeName("olena", "Олена")).toBe(true);
    expect(looksLikeName("yuliyakoval", "Юлія Коваль")).toBe(true);
    expect(looksLikeName("iuliiakoval", "Юлія Коваль")).toBe(true);
    expect(looksLikeName("andrewjack_11", "Андрій")).toBe(false);
    expect(looksLikeName("andrewjack11", "andrew.jack_11")).toBe(false);
  });

  it("двох людей з однаковим імʼям, склеєних старим імпортом, розділяє; той самий чат звʼязує за текстом і секундою", async () => {
    const owner = "Авторські тури";
    const t0 = new Date("2026-12-12T10:00:00Z");
    const a = await ingest(igMessage({ user: "live-1", username: "olena.trip", name: "Олена", account: "ig-arch", text: "Скільки коштує Грузія у травні?", at: t0 }));
    const account = (await db.query.channelAccounts.findFirst({ where: eq(schema.channelAccounts.externalId, "ig-arch") }))!;
    const [job] = await db.insert(schema.importJobs).values({ kind: "ig_archive", channelAccountId: account.id, ownerName: owner, status: "done", total: 2 }).returning();
    for (const id of ["1", "2"]) await db.insert(schema.importItems).values({ jobId: job!.id, doneAt: new Date(), data: { threadId: id, username: "olena", title: "Олена", participants: ["Олена", owner], messages: [] } });
    // Стан після старого імпорту: обидві розмови в одній картці
    const c = await createClient(db, SYSTEM, { displayName: "Олена", origin: "import" });
    const [idn] = await db.insert(schema.channelIdentities).values({ clientId: c.id, channelAccountId: account.id, externalUserId: "archive:1", folderName: "olena", displayName: "Олена" }).returning();
    const [conv] = await db.insert(schema.conversations).values({ channelAccountId: account.id, externalId: "archive:1", kind: "direct", clientId: c.id, identityId: idn!.id, historySyncedAt: new Date() }).returning();
    const msg = (thread: string, at: Date, text: string) => ({ conversationId: conv!.id, clientId: c.id, externalId: `archive:${thread}:${at.getTime()}:0`, direction: "in" as const, senderType: "client" as const, text, sentAt: at, source: "zernio" as const, meta: { archive: true } });
    await db.insert(schema.messages).values([msg("1", new Date("2024-05-01T10:00:00Z"), "Чи є Ісландія?"), msg("2", new Date("2025-03-01T10:00:00Z"), "Мадейра цікавить"), msg("2", new Date(t0.getTime() + 300), "Скільки коштує Грузія у травні?")]);
    while (await runArchiveSplit()) { /* порціями */ }
    expect(await archiveSplitDone(db)).toBe(true);
    const two = (await db.query.channelIdentities.findFirst({ where: eq(schema.channelIdentities.externalUserId, "archive:2") }))!;
    expect(two.clientId).not.toBe(c.id);
    expect(await db.select().from(schema.messages).where(eq(schema.messages.clientId, c.id))).toHaveLength(1);
    expect(await linkArchive(db)).toMatchObject({ linked: 1 });
    const live = await getClientCard(db, a.clientId!);
    const texts = (await db.select().from(schema.messages).where(and(eq(schema.messages.clientId, live.client.id), sql`(meta->>'dupOf') is null`))).map((m) => m.text);
    expect(texts.sort()).toEqual(["Мадейра цікавить", "Скільки коштує Грузія у травні?"].sort());
    expect(live.identities).toHaveLength(1);
    expect((await getClientCard(db, c.id)).client.id).toBe(c.id);
  });
});

it("минулі розсилки: угода лишається на місці з міткою «Розсилка» і типом «Повторне»", async () => {
  const text = "Вітаю! Раніше вас цікавила Грузія, відкрили набір на травень";
  const at = new Date(Date.now() - 3 * DAY * 1000);
  const ids: string[] = [];
  for (const [i, u] of ["m1", "m2"].entries()) ids.push((await ingest(igMessage({ user: u, username: u, out: true, text: `${text} ${i}`, at: new Date(at.getTime() + i * 1000) }))).clientId!);
  await db.update(schema.messages).set({ text });
  while (await runOldMailings(db)) { /* порціями */ }
  const { fixFirstContact } = await import("../src/domain/firstContact");
  expect(await fixFirstContact(db)).toBe(2);
  for (const id of ids) {
    const [d] = await dealsOf(id);
    expect(d!.d.inquiryType).toBe("repeat");
    expect((await dealTags(d!.d.id)).sort()).toEqual(["mailing", "repeat"]);
  }
});
