import { eq, sql } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { kommoUsers } from "../src/connectors/kommoApi";
import { db, schema } from "../src/db/client";
import { dedupeConversations } from "../src/domain/dedupe";
import { fixFirstContact } from "../src/domain/firstContact";
import { ingest } from "../src/domain/ingest";
import { linkSubscribers } from "../src/domain/kommoPeople";
import { setSecret } from "../src/lib/settings";
import { dealsOf, dealTags, igMessage } from "./helpers";

const MIN = 60_000;

/** Угода Kommo від підписки і вітання бота в Instagram за хвилину після неї */
async function subscriber(nick: string, contact: number, o: { tags?: string[]; ago?: number; welcomeAfter?: number } = {}) {
  const at = new Date(Date.now() - (o.ago ?? 60 * MIN));
  const { clientId } = await ingest(igMessage({ user: `ig-${nick}`, username: nick, out: true, text: "Раді бачити вас серед наших пташок", at: new Date(at.getTime() + (o.welcomeAfter ?? 63_000)) }));
  await db.insert(schema.kommoContactsTable).values({ contactId: contact, name: nick });
  await db.insert(schema.kommoLeadsTable).values({ leadId: contact, contactId: contact, pipelineId: 1, pipeline: "Головна воронка", status: "Нові клієнти", tags: o.tags ?? ["Subscribe_IvanTour"], createdAt: at, updatedAt: at });
  return clientId!;
}

it("новий підписник: вітання бота - це «Підписка» на етапі «Підписався», а не «Менеджер написав першим»", async () => {
  const id = await subscriber("sub_one", 1);
  const [before] = await dealsOf(id);
  expect(before).toMatchObject({ stage: "in_work", d: { inquiryType: "outbound" } });
  expect(await linkSubscribers(db, new Date(0))).toBe(1);
  const [d] = await dealsOf(id);
  expect(d).toMatchObject({ stage: "subscribed", d: { inquiryType: "subscription" } });
  expect(await dealTags(d!.d.id)).toEqual(["subscription"]);
  expect((await db.select().from(schema.touchpoints).where(eq(schema.touchpoints.dealId, d!.d.id))).map((t) => t.inquiryType)).toEqual(["subscription"]);
  // Уже звʼязаного не чіпаємо вдруге
  expect(await linkSubscribers(db, new Date(0))).toBe(0);
  // Людина написала сама - звичайне нове звернення
  await ingest(igMessage({ user: "ig-sub_one", username: "sub_one", text: "Скільки коштує Японія?" }));
  expect((await dealsOf(id))[0]!.stage).toBe("new_inquiry");
});

it("менеджер написав підписнику сам - угода лишається «В роботі», але тип правильний", async () => {
  const id = await subscriber("sub_two", 2, { ago: 180 * MIN });
  await ingest(igMessage({ user: "ig-sub_two", username: "sub_two", out: true, text: "Олено, яка країна цікавить?", at: new Date(Date.now() - 60 * MIN) }));
  await linkSubscribers(db, new Date(0));
  expect((await dealsOf(id))[0]).toMatchObject({ stage: "in_work", d: { inquiryType: "subscription" } });
});

it("без мітки підписки, з іншим часом або з іншим ніком нічого не змінюється", async () => {
  const noTag = await subscriber("sub_three", 3, { tags: ["Японія"] });
  const late = await subscriber("sub_four", 4, { ago: 300 * MIN, welcomeAfter: 120 * MIN });
  await subscriber("sub_five", 5);
  await db.update(schema.kommoContactsTable).set({ name: "someone_else" }).where(eq(schema.kommoContactsTable.contactId, 5));
  expect(await linkSubscribers(db, new Date(0))).toBe(0);
  await fixFirstContact(db);
  for (const id of [noTag, late]) expect((await dealsOf(id))[0]).toMatchObject({ stage: "in_work", d: { inquiryType: "outbound" } });
});

it("знайома людина підписалась: тип «Повторне», угода все одно чекає на етапі «Підписався»", async () => {
  const id = await subscriber("sub_six", 6);
  const old = new Date(Date.now() - 90 * 86400_000);
  await db.insert(schema.kommoLeadsTable).values({ leadId: 60, contactId: 6, pipelineId: 2, pipeline: "Тур_Грузія", status: "Нагадування", tags: [], createdAt: old, updatedAt: old });
  await linkSubscribers(db, new Date(0));
  expect((await dealsOf(id))[0]).toMatchObject({ stage: "subscribed", d: { inquiryType: "repeat" } });
});

it("злиття двох розмов: копії з однаковим ID позначені, переписка не задвоюється в пошуку і підрахунках", async () => {
  const at = new Date(Date.now() - 60 * MIN);
  const { clientId } = await ingest(igMessage({ user: "twin", username: "twin", text: "Що далі?", id: "same-id", at }));
  const [conv] = await db.select().from(schema.conversations).where(eq(schema.conversations.clientId, clientId!));
  const { id: _id, externalId: _ext, ...rest } = conv!;
  const [other] = await db.insert(schema.conversations).values({ ...rest, externalId: "conv-second" }).returning();
  await db.insert(schema.messages).values([
    { conversationId: other!.id, clientId, externalId: "same-id", direction: "in", senderType: "client", text: "Що далі?", sentAt: at, source: "zernio" },
    { conversationId: other!.id, clientId, externalId: "only-here", direction: "in", senderType: "client", text: "Дякую", sentAt: new Date(at.getTime() + 1000), source: "zernio" },
  ]);
  await dedupeConversations(db, { clientId: clientId! });
  const shown = await db.select().from(schema.messages).where(sql`${schema.messages.clientId} = ${clientId} and (${schema.messages.meta}->>'dupOf') is null`);
  expect(shown.map((m) => m.text).sort()).toEqual(["Дякую", "Що далі?"]);
});

it("Kommo обірвав зʼєднання: запит повторюється сам, у помилці видно причину", async () => {
  await setSecret("KOMMO_TOKEN", "t", null);
  const net = () => Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });
  const mock = vi.fn().mockRejectedValueOnce(net()).mockResolvedValueOnce(new Response("", { status: 502 })).mockResolvedValue(new Response(JSON.stringify({ _embedded: { users: [{ id: 1, name: "Іван" }] } }), { status: 200 }));
  vi.stubGlobal("fetch", mock);
  expect(await kommoUsers()).toHaveLength(1);
  expect(mock).toHaveBeenCalledTimes(3);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(net()));
  await expect(kommoUsers()).rejects.toThrow("ECONNRESET");
  vi.unstubAllGlobals();
});
