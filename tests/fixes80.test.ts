import { afterEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import { ingest } from "../src/domain/ingest";
import { dedupeConversations } from "../src/domain/dedupe";
import { matchCta, runCtaBackfill, runDirectionBackfill } from "../src/domain/cta";
import { clientFeed } from "../src/domain/workspace";
import { afterHistory } from "../src/domain/history";
import { boardDeals, moveDeal, placeOnBoard } from "../src/domain/deals";
import { stageId } from "../src/domain/refs";
import { SYSTEM } from "../src/domain/audit";
import { importBookingSheet } from "../src/domain/bookings";
import { clearChatCache, remote, setRemote } from "../src/connectors/remote";
import { dealsOf, igMessage } from "./helpers";

const original = { ...remote };
afterEach(() => { setRemote(original); clearChatCache(); });
const admin = { id: "00000000-0000-0000-0000-000000000000", permissions: { scope: "all", pipelines: "*", channels: "*", sensitive: {}, sections: {} } } as never;

describe("записи 80-89", () => {
  it("відлуння повідомлення з CRM під іншим ID не дублюється; старі дублі позначаються і не показуються", async () => {
    const r = await ingest(igMessage({ user: "echo", text: "Добрий день" }));
    const conv = (await db.select().from(schema.conversations))[0]!;
    // Відправлене з CRM (ID відповіді Zernio)
    await db.insert(schema.messages).values({ conversationId: conv.id, clientId: r.clientId, externalId: "crm-1", direction: "out", senderType: "user", text: "Ось програма туру", sentAt: new Date(), source: "zernio" });
    // Відлуння з ID Instagram
    const e = await ingest(igMessage({ user: "echo", out: true, text: "Ось програма туру", id: "ig-mid-1" }));
    expect(e.status).toBe("duplicate");
    const outs = await db.select().from(schema.messages).where(and(eq(schema.messages.conversationId, conv.id), eq(schema.messages.direction, "out")));
    expect(outs).toHaveLength(1);
    expect((outs[0]!.meta as any).platformMessageId).toBe("ig-mid-1");
    // Дубль, що встиг зберегтися раніше - позначається при прибиранні
    await db.insert(schema.messages).values({ conversationId: conv.id, clientId: r.clientId, externalId: "crm-2", direction: "out", senderType: "user", text: "Ціна 2990", sentAt: new Date(), source: "zernio" });
    await db.insert(schema.messages).values({ conversationId: conv.id, clientId: r.clientId, externalId: "ig-mid-2", direction: "out", senderType: "native_app", text: "Ціна 2990", sentAt: new Date(), source: "zernio" });
    const d = await dedupeConversations(db, { messages: true });
    expect(d.messages).toBe(1);
    const feed = await clientFeed(db, admin, r.clientId!, null);
    expect(feed.messages.filter((m) => m.text === "Ціна 2990")).toHaveLength(1);
  });

  it("дві розмови однієї людини в одному акаунті (архів + Zernio) зливаються, повтори ховаються", async () => {
    const t = new Date(Date.now() - 3600_000);
    const a = await ingest(igMessage({ user: "u1", username: "olena", text: "Хочу дізнатися більше про подорож до Перу", at: t }));
    const arch = igMessage({ user: "archive:t1", username: "olena", text: "Хочу дізнатися більше про подорож до Перу", at: t, conv: "archive:t1", id: "archive:t1:1" });
    arch.history = true; arch.message.meta = { archive: true };
    const b = await ingest(arch);
    const arch2 = igMessage({ user: "archive:t1", username: "olena", text: "Давно хотіла", at: new Date(t.getTime() - 86400_000 * 30), conv: "archive:t1", id: "archive:t1:0" });
    arch2.history = true; arch2.message.meta = { archive: true };
    await ingest(arch2);
    // Автозвʼязка злила людей - дві розмови в однієї людини
    await db.update(schema.conversations).set({ clientId: a.clientId }).where(eq(schema.conversations.externalId, "archive:t1"));
    await db.update(schema.messages).set({ clientId: a.clientId }).where(sql`client_id = ${b.clientId}`);
    const r = await dedupeConversations(db, { clientId: a.clientId! });
    expect(r.conversations).toBe(1);
    const feed = await clientFeed(db, admin, a.clientId!, null);
    expect(feed.conversations).toHaveLength(1);
    expect(feed.messages.map((m) => m.text)).toEqual(["Давно хотіла", "Хочу дізнатися більше про подорож до Перу"]);
  });

  it("заготовлений текст реклами - заявка з реклами з напрямком і кампанією", async () => {
    expect(matchCta("Хочу дізнатися більше про подорож у Н. Зеландію")?.direction).toBe("Нова Зеландія");
    expect(matchCta("хочу забронювати місце в турі «Велика Ісландія»!")?.direction).toBe("Велика Ісландія");
    expect(matchCta("Добрий день, скільки коштує?")).toBeNull();
    const r = await ingest(igMessage({ user: "cta1", text: "Хочу дізнатися більше про подорож на Маврикій" }));
    const [d] = await dealsOf(r.clientId!);
    expect(d!.d.inquiryType).toBe("ad_retarget");
    const dir = (await db.select().from(schema.directions)).find((x) => x.name === "Маврикій")!;
    expect(d!.d.directionId).toBe(dir.id);
    const tp = await db.query.touchpoints.findFirst({ where: eq(schema.touchpoints.dealId, d!.d.id) });
    expect(tp!.campaignName).toBe("Маврикій / Ретаргет / DM");
  });

  it("старі переписки: органіка з заготовленим текстом стає рекламою, угода без напрямку отримує напрямок", async () => {
    const at = new Date(Date.now() - 20 * 86400_000);
    const r = await ingest(igMessage({ user: "old1", text: "Хочу дізнатися більше про подорож до Японії", at }));
    // Імітуємо стару угоду «органіка» без напрямку (до появи правила)
    const [d0] = await dealsOf(r.clientId!);
    await db.update(schema.deals).set({ inquiryType: "organic", directionId: null }).where(eq(schema.deals.id, d0!.d.id));
    await db.update(schema.touchpoints).set({ inquiryType: "organic", campaignName: null, adSource: null, directionId: null, audience: null }).where(eq(schema.touchpoints.dealId, d0!.d.id));
    const res = await runCtaBackfill(db);
    expect(res.applied).toBe(1);
    const [d] = await dealsOf(r.clientId!);
    expect(d!.d.inquiryType).toBe("ad_cold");
    expect(d!.d.directionId).toBe((await db.select().from(schema.directions)).find((x) => x.name === "Японія")!.id);
    // Напрямок із тексту для угоди без заготовленого тексту
    const r2 = await ingest(igMessage({ user: "old2", text: "Добрий день, цікавить Перу на весну", at }));
    const [e] = await dealsOf(r2.clientId!);
    await db.update(schema.deals).set({ directionId: null, createdAt: at }).where(eq(schema.deals.id, e!.d.id));
    await runDirectionBackfill(db);
    const [e2] = await dealsOf(r2.clientId!);
    expect(e2!.d.directionId).toBe((await db.select().from(schema.directions)).find((x) => x.name === "Перу")!.id);
  });

  it("менеджер написав першим людині із закритою угодою - нова угода після догрузки", async () => {
    const r = await ingest(igMessage({ user: "tg1", text: "Дякую, подумаю", at: new Date(Date.now() - 40 * 86400_000) }));
    const [d] = await dealsOf(r.clientId!);
    await moveDeal(db, SYSTEM, d!.d.id, await stageId(db, "main", "lost"), { reason: "manual", lostReason: "Думає", at: new Date(Date.now() - 39 * 86400_000) } as never);
    // Повідомлення менеджера з телефону прийшло лише догрузкою (без вебхука)
    const ev = igMessage({ user: "tg1", out: true, text: "Вітаю! Є нова дата туру", at: new Date(Date.now() - 3600_000) });
    ev.history = true;
    await ingest(ev);
    const conv = (await db.select().from(schema.conversations))[0]!;
    const account = (await db.select().from(schema.channelAccounts))[0]!;
    await db.transaction((tx) => afterHistory(tx, conv.id, account, null));
    const deals = await dealsOf(r.clientId!);
    expect(deals).toHaveLength(2);
    expect(deals.find((x) => x.d.status === "open")!.d.inquiryType).toBe("outbound");
  });

  it("порядок карток у колонці зберігається; при зміні етапу картка йде нагору", async () => {
    const ids: string[] = [];
    for (const u of ["b1", "b2", "b3"]) { const r = await ingest(igMessage({ user: u })); ids.push((await dealsOf(r.clientId!))[0]!.d.id); }
    const st = (await db.select().from(schema.deals).where(eq(schema.deals.id, ids[0]!)))[0]!.stageId;
    const column = async () => (await boardDeals(db, admin, { pipelineCode: "main" })).find((c) => c.stageId === st)!.cards.map((c) => c.id);
    await placeOnBoard(db, SYSTEM, ids[2]!, st, null);
    await placeOnBoard(db, SYSTEM, ids[0]!, st, ids[2]!);
    expect(await column()).toEqual([ids[2], ids[0], ids[1]]);
    // Перетягування між двома картками не змінює решту, навіть багато разів поспіль
    for (let i = 0; i < 70; i++) { await placeOnBoard(db, SYSTEM, ids[1]!, st, ids[2]!); await placeOnBoard(db, SYSTEM, ids[0]!, st, ids[2]!); }
    expect(await column()).toEqual([ids[2], ids[0], ids[1]]);
    await moveDeal(db, SYSTEM, ids[0]!, await stageId(db, "main", "qualification"), { reason: "manual" });
    expect((await db.select().from(schema.deals).where(eq(schema.deals.id, ids[0]!)))[0]!.boardPosition).toBeNull();
  });
});
