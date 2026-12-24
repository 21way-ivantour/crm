import { afterEach, describe, expect, it, vi } from "vitest";
import { and, eq, isNull, sql } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import { autoLinkClients } from "../src/domain/autolink";
import { ARCHIVE, KOMMO, LIVE, matchCopies, type Copy } from "../src/domain/copies";
import { mergeClients } from "../src/domain/clients";
import { foldKommoDeals } from "../src/domain/dealDups";
import { restoreDeal } from "../src/domain/deals";
import { dedupeConversations, dedupeRecent } from "../src/domain/dedupe";
import { measureDuplicates } from "../src/domain/dupStats";
import { ingest } from "../src/domain/ingest";
import { mcpHandle } from "../src/domain/mcp";
import { pipelineId, stageId } from "../src/domain/refs";
import { dealsOf, igMessage } from "./helpers";

const T = Date.parse("2026-12-24T08:41:24Z");
let n = 0;
const row = (rank: number, ms: number, text: string | null, o: Partial<Copy> = {}): Copy => ({ id: `${["live", "arch", "kommo"][rank]}${++n}`, at: T + ms, rank, text, files: 0, comment: false, ...o });
const pairs = (...rows: Copy[]) => [...matchCopies(rows)];
afterEach(() => vi.unstubAllGlobals());

describe("запис 141: копії того самого повідомлення", () => {
  it("Kommo зберіг текст до правки - це те саме повідомлення; інші слова тієї ж секунди - інше", () => {
    const live = row(LIVE, 0, "Мене цікавить ретрит на Мадейрі. Хочу дізнатися деталі та забронювати місце."), k = row(KOMMO, 0, "Мене цікавить ретрит на Мадейрі. Хочу дізнатися деталі.");
    expect(pairs(live, k)).toEqual([[k.id, live.id]]);
    const a = row(LIVE, 0, "Хочете забронювати місця за собою?"), b = row(KOMMO, 0, "Хочете забронювати місце за собою?🙌🏼");
    expect(pairs(a, b)).toEqual([[b.id, a.id]]);
    expect(pairs(row(LIVE, 200, "Що входить у ціну?"), row(KOMMO, 0, "Яка програма?"))).toEqual([]);
    expect(pairs(row(LIVE, 0, "Доброго ранку! Повідомлю, щойно надійде"), row(KOMMO, 0, "Сума в євро: 150 €"))).toEqual([]);
  });

  it("заглушка Kommo й «надсилає вкладення» з архіву - це той самий пересланий допис, а текст поруч лишається", () => {
    const post = row(LIVE, 11, null, { files: 1 }), text = row(LIVE, 672, "Що входить у ціну?");
    const stub = row(KOMMO, 0, "The message could not be displayed due to API restrictions"), kt = row(KOMMO, 0, "Що входить у ціну?"), arch = row(ARCHIVE, 11, "Віталій надсилає вкладення.");
    expect(new Map(pairs(post, text, stub, kt, arch))).toEqual(new Map([[stub.id, post.id], [kt.id, text.id], [arch.id, post.id]]));
  });

  it("Kommo проти архіву, коментар у чаті, різниця лише в емодзі", () => {
    const arch = row(ARCHIVE, 180, "Багато хто летить на Аравію ✈️"), k = row(KOMMO, 0, "Багато хто летить на Аравію");
    expect(pairs(arch, k)).toEqual([[k.id, arch.id]]);
    const comment = row(LIVE, 3_800, "Хочу в Перу!", { comment: true }), kc = row(KOMMO, 0, "Хочу в Перу!");
    expect(pairs(comment, kc)).toEqual([[kc.id, comment.id]]);
    expect(pairs(row(LIVE, 20_000, "Хочу в Перу!", { comment: true }), row(KOMMO, 0, "Хочу в Перу!"))).toEqual([]);
  });

  it("альбом не злипається, повтори менеджера лишаються, одне повідомлення закриває одну копію", () => {
    const album = [0, 0, 0, 0].map(() => row(KOMMO, 0, null, { files: 1 }));
    expect(pairs(...album)).toEqual([]);
    const live = [row(LIVE, 100, null, { files: 1 }), row(LIVE, 300, null, { files: 1 })];
    expect(pairs(...album, ...live)).toHaveLength(2);
    expect(pairs(row(LIVE, 100, null, { files: 4 }), ...album)).toHaveLength(4);
    const twice = [row(LIVE, 0, "Чекаю на відповідь"), row(LIVE, 4_000, "Чекаю на відповідь")], copies = [row(KOMMO, 0, "Чекаю на відповідь"), row(KOMMO, 4_000, "Чекаю на відповідь")];
    expect(new Map(pairs(...twice, ...copies))).toEqual(new Map([[copies[0]!.id, twice[0]!.id], [copies[1]!.id, twice[1]!.id]]));
    // Уже позначена копія зайняла своє повідомлення: ще одна до нього не чіпляється
    expect(pairs(twice[0]!, { ...copies[0]!, dupOf: twice[0]!.id }, row(KOMMO, 1_000, "Чекаю на відповідь", { files: 0 }))).toEqual([]);
  });

  it("одне джерело двічі віддало текст; службовий рядок архіву біля справжнього повідомлення", () => {
    const a = row(ARCHIVE, 0, "Вітаю! Надсилаю деталі"), b = row(ARCHIVE, 400, "Вітаю! Надсилаю деталі");
    expect(pairs(a, b)).toEqual([[b.id, a.id]]);
    const hello = row(KOMMO, 0, "Дякую за підписку!"), service = row(ARCHIVE, 100, "You messaged vitalii because they followed your account.");
    expect(pairs(hello, service)).toEqual([[service.id, hello.id]]);
    expect(pairs(service)).toEqual([]);
  });

  it("у базі: копія ховається за хвилину, нічого не видаляється", async () => {
    const at = new Date(Date.now() - 60_000);
    at.setMilliseconds(640);
    const { clientId } = await ingest(igMessage({ user: "u", text: "Хочу дізнатися деталі та забронювати місце", at }));
    const [conv] = await db.select().from(schema.conversations).where(eq(schema.conversations.clientId, clientId!));
    const put = (externalId: string, text: string | null, when: Date, meta: object) => db.insert(schema.messages).values({ conversationId: conv!.id, clientId, externalId, direction: "in", senderType: "client", text, sentAt: when, source: "zernio", meta });
    await put("kommo:1", "Хочу дізнатися деталі", new Date(Math.floor(+at / 1000) * 1000), { archive: true, kommo: true });
    await put("kommo:2", "Скільки коштує?", new Date(+at - 86400_000), { archive: true, kommo: true });
    const shown = async () => (await db.select({ id: schema.messages.externalId }).from(schema.messages).where(and(eq(schema.messages.clientId, clientId!), sql`meta->>'dupOf' is null`))).map((r) => r.id);
    expect((await dedupeRecent(db, new Date(Date.now() - 300_000))).marked).toBe(1);
    expect(await shown()).not.toContain("kommo:1");
    expect(await shown()).toContain("kommo:2");
    expect(await db.select().from(schema.messages).where(eq(schema.messages.clientId, clientId!))).toHaveLength(3);
    expect((await dedupeConversations(db, { messages: true })).messages).toBe(0);
  });
});

describe("запис 141: дублі угод і карток", () => {
  const kommoDeal = async (clientId: string, createdAt: Date, leadId: number, status: "lost" | "won" = "lost") => (await db.insert(schema.deals).values({
    clientId, pipelineId: await pipelineId(db, "main"), stageId: await stageId(db, "main", "lost"), title: `Lead #${leadId}`, status, createdAt, customFields: { kommo: { leadId, status: "Закрито" } },
  }).returning())[0]!;

  it("закрита угода з Kommo про те саме звернення ховається, стара й успішна лишаються; повернути можна", async () => {
    const at = new Date(Date.now() - 3600_000);
    const { clientId } = await ingest(igMessage({ user: "d", text: "Цікавить Перу", at }));
    const live = (await dealsOf(clientId!))[0]!.d;
    const same = await kommoDeal(clientId!, new Date(+at + 1000), 1), old = await kommoDeal(clientId!, new Date(+at - 90 * 86400_000), 2);
    const paid = await kommoDeal(clientId!, new Date(+at + 2000), 3, "won");
    expect(await foldKommoDeals(db)).toBe(1);
    expect(await foldKommoDeals(db)).toBe(0);
    const left = (await dealsOf(clientId!)).filter((x) => !x.d.deletedAt).map((x) => x.d);
    expect(left.map((d) => d.id).sort()).toEqual([live.id, old.id, paid.id].sort());
    expect(left.find((d) => d.id === live.id)!.customFields).toMatchObject({ kommo: { leadId: 1 } });
    await restoreDeal(db, { userId: null }, same.id);
    expect(await db.select().from(schema.deals).where(and(eq(schema.deals.id, same.id), isNull(schema.deals.deletedAt)))).toHaveLength(1);
  });

  it("один нік у двох наших акаунтах Instagram - одна картка з однією відкритою угодою; різні ніки не чіпаємо", async () => {
    const a = await ingest(igMessage({ user: "1", username: "olena.travel", name: "Олена", account: "ig-1", text: "Цікавить Перу" }));
    const b = await ingest(igMessage({ user: "2", username: "Olena.Travel", name: "Olena", account: "ig-2", text: "Добрий день" }));
    const c = await ingest(igMessage({ user: "3", username: "olena.travels", name: "Олена", account: "ig-2", text: "Добрий день" }));
    if (a.clientId !== b.clientId) await autoLinkClients(db);
    const left = await db.select().from(schema.clients).where(and(isNull(schema.clients.deletedAt), isNull(schema.clients.mergedIntoId)));
    expect(left).toHaveLength(2);
    expect(left.map((x) => x.id)).toContain(c.clientId);
    expect(await db.select().from(schema.deals).where(and(eq(schema.deals.status, "open"), isNull(schema.deals.deletedAt)))).toHaveLength(2);
  });

  it("два живі профілі одного акаунта в одній картці видно в стані CRM разом з причиною обʼєднання", async () => {
    const a = await ingest(igMessage({ user: "k1", name: "Oleksandra", text: "Цікавить Перу" })), b = await ingest(igMessage({ user: "k2", name: "Oleksandra", text: "Добрий день" }));
    await mergeClients(db, { userId: null }, a.clientId!, b.clientId!, "Те саме імʼя: угода з Kommo");
    const r = await measureDuplicates(db);
    expect(r.merges).toMatchObject([{ reason: "Те саме імʼя", by_person: false, undone: false, n: 1 }]);
    expect(r.glued).toMatchObject([{ platform: "instagram", kind: "live", cards: 1, most: 2, reasons: "Те саме імʼя" }]);
    const card = JSON.stringify(await mcpHandle(db, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_client", arguments: { client_id: a.clientId } } }));
    expect(card).toContain("merged_cards");
    expect(card).toContain("Те саме імʼя: угода з Kommo");
  });
});
