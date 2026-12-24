import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import { mergeClients, suggestDuplicate } from "../src/domain/clients";
import { recordFieldChanges, SYSTEM } from "../src/domain/audit";
import { SAME_ARCHIVE, tryAutoMerge } from "../src/domain/autolink";
import { ingest } from "../src/domain/ingest";
import { givenNameOnly, splitNamesakes } from "../src/domain/namesakes";
import { dealsOf, igMessage } from "./helpers";

const WHY = "Те саме імʼя: угода з Kommo без переписки і переписка в месенджері";
const contact = (contactId: number, name: string, clientId: string | null = null) => db.insert(schema.kommoContactsTable).values({ contactId, name, clientId });
const run = async () => { while (await splitNamesakes(db)); };
const alive = async () => (await db.select().from(schema.clients)).filter((c) => !c.deletedAt).map((c) => c.id).sort();
const person = async (user: string, name: string, text: string, o: Record<string, unknown> = {}) => (await ingest(igMessage({ user, name, text, ...o }))).clientId!;

describe("запис 144: тезки в одній картці", () => {
  it("саме імʼя без прізвища - не ключ", () => {
    for (const x of ["Oleksandra", "oleksandra", "Олена 🌸", " Анна-Марія ", "Наталʼя"]) expect(givenNameOnly(x)).toBe(true);
    for (const x of ["Олена Коваль", "olena.travel", "olena_k", "Olena7", "", null]) expect(givenNameOnly(x)).toBe(false);
  });

  it("двох Олександр розділяє: у кожної свій чат, своя відкрита угода і свій напрямок; підказку закрито", async () => {
    const a = await person("a", "Oleksandra", "Хочу дізнатися більше про тур в Ірландію"), b = await person("b", "Oleksandra", "Цікавить Норвегія");
    await contact(1, "Oleksandra", a); await contact(2, "oleksandra", b);
    await suggestDuplicate(db, a, b, WHY);
    await mergeClients(db, SYSTEM, a, b, WHY);
    // Поки картка була спільна, CRM узяла напрямок з чужої переписки
    const mine = (await dealsOf(a)).find((x) => x.d.status === "open" && !x.d.deletedAt)!.d;
    const norway = await db.query.directions.findFirst({ where: eq(schema.directions.name, "Норвегія") });
    await db.update(schema.deals).set({ directionId: norway!.id }).where(eq(schema.deals.id, mine.id));
    await recordFieldChanges(db, SYSTEM, "deal", mine.id, mine as Record<string, unknown>, { directionId: norway!.id });

    await run();
    expect(await alive()).toEqual([a, b].sort());
    for (const id of [a, b]) {
      expect(await db.select().from(schema.conversations).where(eq(schema.conversations.clientId, id))).toHaveLength(1);
      expect((await dealsOf(id)).filter((x) => x.d.status === "open" && !x.d.deletedAt)).toHaveLength(1);
    }
    expect((await dealsOf(a)).find((x) => !x.d.deletedAt)!.d.directionId).toBe(mine.directionId);
    expect(await db.select().from(schema.duplicateSuggestions)).toMatchObject([{ status: "dismissed" }]);
    expect(await splitNamesakes(db)).toBe(0);
  });

  it("чат, що прийшов уже на спільну картку, повертається своїй людині разом з угодою", async () => {
    const a = await person("a", "Tatyana", "Цікавить Перу");
    const [b] = await db.insert(schema.clients).values({ displayName: "Tatyana", customFields: { kommoContactId: "2" } }).returning();
    await contact(1, "Tatyana", a); await contact(2, "Tatyana", b!.id);
    await db.insert(schema.kommoTalks).values({ talkId: 20, chatId: "chat-b", contactId: 2, origin: "instagram_business" });
    await mergeClients(db, SYSTEM, a, b!.id, WHY);
    const late = await person("b", "Tatyana", "Добрий день, цікавить Ісландія");
    const [conv] = await db.select().from(schema.conversations).where(eq(schema.conversations.clientId, late));
    await db.insert(schema.kommoChatLinks).values({ chatId: "chat-b", conversationId: conv!.id, hits: 2 });
    await mergeClients(db, SYSTEM, a, late, "Автозвʼязка: той самий чат у Kommo і в месенджері");
    expect(await alive()).toEqual([a]);

    await run();
    expect(await alive()).toEqual([a, b!.id].sort());
    expect((await db.query.conversations.findFirst({ where: eq(schema.conversations.id, conv!.id) }))!.clientId).toBe(b!.id);
    expect((await dealsOf(b!.id)).filter((x) => x.d.status === "open" && !x.d.deletedAt)).toHaveLength(1);
    expect((await dealsOf(a)).filter((x) => x.d.status === "open" && !x.d.deletedAt)).toHaveLength(1);
  });

  it("не чіпає те, що підтверджує переписка, імʼя з прізвищем і рідкісне імʼя", async () => {
    // Чат Kommo другого контакту був у головній картці ще до обʼєднання
    const a = await person("a", "Iryna", "Цікавить Перу");
    const [conv] = await db.select().from(schema.conversations).where(eq(schema.conversations.clientId, a));
    const extra = async (name: string, id: number) => (await db.insert(schema.clients).values({ displayName: name, customFields: { kommoContactId: String(id) } }).returning())[0]!.id;
    const b = await extra("Iryna", 2);
    await contact(1, "Iryna", a); await contact(2, "Iryna", b);
    await db.insert(schema.kommoTalks).values({ talkId: 20, chatId: "chat-a", contactId: 2, origin: "instagram_business" });
    await db.insert(schema.kommoChatLinks).values({ chatId: "chat-a", conversationId: conv!.id, hits: 3 });
    await mergeClients(db, SYSTEM, a, b, WHY);
    const c = await person("c", "Олена Коваль", "Цікавить Перу"), d = await extra("Олена Коваль", 4);
    await contact(3, "Олена Коваль", c); await contact(4, "Олена Коваль", d);
    await mergeClients(db, SYSTEM, c, d, WHY);
    const e = await person("e", "Zlatoslava", "Цікавить Перу"), f = await extra("Zlatoslava", 6);
    await contact(6, "Zlatoslava", f);
    await mergeClients(db, SYSTEM, e, f, WHY);
    await run();
    expect(await alive()).toEqual([a, c, e].sort());
  });

  it("два живі чати одного акаунта - різні люди, навіть якщо імʼя з прізвищем однакове", async () => {
    const a = await person("a", "Олена Коваль", "Цікавить Перу", { username: "olena.k" }), b = await person("b", "Олена Коваль", "Цікавить Перу", { username: "kovalolena" });
    await mergeClients(db, SYSTEM, a, b, WHY);
    await run();
    expect(await alive()).toEqual([a, b].sort());
  });

  it("автозвʼязка: дві розмови архіву в одній картці розділяються, а нова така склейка не відбувається", async () => {
    const live = await person("a", "Анна", "Цікавить Перу");
    const account = (await db.query.channelAccounts.findFirst({ where: eq(schema.channelAccounts.externalId, "ig-1") }))!;
    const archived = async (n: number, folder: string) => {
      const [c] = await db.insert(schema.clients).values({ displayName: "Анна" }).returning();
      await db.insert(schema.channelIdentities).values({ clientId: c!.id, channelAccountId: account.id, externalUserId: `archive:${n}`, folderName: folder, displayName: "Анна" });
      return c!.id;
    };
    const own = await archived(1, "anna"), other = await archived(2, "anna"), third = await archived(3, "anna");
    await mergeClients(db, SYSTEM, live, own, `Автозвʼязка: ${SAME_ARCHIVE}`);
    await mergeClients(db, SYSTEM, live, other, `Автозвʼязка: ${SAME_ARCHIVE}`);
    expect(await tryAutoMerge(db, live, third, SAME_ARCHIVE)).toBeNull();
    await run();
    expect(await alive()).toEqual([live, other, third].sort());
    // Та сама людина з тим самим справжнім ніком - одна картка
    const nick1 = await archived(4, "anna.trip_7"), nick2 = await archived(5, "anna.trip_7");
    expect(await tryAutoMerge(db, nick1, nick2, SAME_ARCHIVE)).not.toBeNull();
  });
});
