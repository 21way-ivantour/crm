import { describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import { createUser } from "../src/domain/auth";
import { mergeClients } from "../src/domain/clients";
import { moveDeal, updateDeal } from "../src/domain/deals";
import { ingest } from "../src/domain/ingest";
import { stageId } from "../src/domain/refs";
import { autoStep, readChat, refreshSignals, runSignals, runSleeping } from "../src/domain/signals";
import { generateAutoTasks } from "../src/domain/tasks";
import { askedCount, setStep, todayData } from "../src/domain/today";
import { addDays, kyivDay, kyivTime } from "../src/lib/kyiv";
import { DEFAULT_ROLES, permissionsSchema } from "../src/lib/permissions";
import { dealsOf, igMessage } from "./helpers";

const DAY = 86400_000;
const ago = (days: number, extraMin = 0) => new Date(Date.now() - days * DAY + extraMin * 60_000);
const admin = { id: "00000000-0000-0000-0000-000000000001", permissions: permissionsSchema.parse(DEFAULT_ROLES[0]!.permissions) };
const say = async (user: string, text: string, at: Date, o: { out?: boolean; name?: string } = {}) => (await ingest(igMessage({ user, text, at, out: o.out, name: o.name ?? user }))).clientId!;
const deal = async (clientId: string) => (await dealsOf(clientId))[0]!;
const direction = async (code: string) => (await db.query.directions.findFirst({ where: eq(schema.directions.code, code) }))!;

describe("хто чекає відповіді", () => {
  it("хто відмовився, тому нагадати через 14 днів, а не через 2", () => {
    const at = (h: number) => new Date(Date.now() - h * 3600_000);
    const m = (direction: "in" | "out", text: string, h: number) => ({ id: text, clientId: "c", direction, auto: false, mailing: false, text, at: at(h), type: null, story: null, post: null, files: 0 });
    const days = (last: string) => { const r = readChat([m("in", "Скільки коштує?", 9), m("out", "2 690 €", 8), m("in", last, 7), m("out", "Гарного дня!", 6), m("in", "Дякую", 5)]); return Math.round((+autoStep(r)! - +at(5)) / 86400_000); };
    expect(days("Подумаю ще")).toBeLessThanOrEqual(3);
    expect(days("Дякую, але поки що ні")).toBeGreaterThanOrEqual(13);
  });

  it("питання чекає, подяка і смайлик - ні; відповідь закриває питання", async () => {
    const c = await say("a", "Скільки коштує тур?", ago(0, -60));
    expect((await deal(c)).d.askedAt).not.toBeNull();
    await say("a", "2 690 € з людини", ago(0, -50), { out: true });
    expect((await deal(c)).d.askedAt).toBeNull();
    await say("a", "Дякую ❤️", ago(0, -40));
    await say("a", "👍", ago(0, -30));
    const d = (await deal(c)).d;
    expect(d.askedAt).toBeNull();
    expect(d.offeredAt).not.toBeNull();
    // Ціну отримали, подякували й мовчать - нагадати через 2 дні о 9:00
    expect(d.nextStepAuto).toBe(true);
    expect(d.nextStepAt).toEqual(kyivTime(addDays(kyivDay(ago(0, -30)), 2), 9));
  });

  it("питання в одному месенджері закриває відповідь в іншому; старе питання не губиться за подякою", async () => {
    const c = await say("b", "Які дати?", ago(1));
    await say("b", "Дякую", ago(1, 5));
    expect((await deal(c)).d.askedAt).toEqual(new Date(ago(1).setMilliseconds((await deal(c)).d.askedAt!.getMilliseconds())));
    const [conv] = await db.select().from(schema.conversations).where(eq(schema.conversations.clientId, c));
    const [acc] = await db.insert(schema.channelAccounts).values({ platform: "telegram", provider: "unipile", externalId: "tg-1", name: "Telegram" }).returning();
    const [tg] = await db.insert(schema.conversations).values({ channelAccountId: acc!.id, externalId: "tg-c", kind: "direct", clientId: c }).returning();
    expect(conv).toBeTruthy();
    await db.insert(schema.messages).values({ conversationId: tg!.id, clientId: c, externalId: "tg-m", direction: "out", senderType: "native_app", text: "Відповіла вам тут", sentAt: ago(0, -5), source: "unipile" });
    await runSignals(db);
    expect((await deal(c)).d.askedAt).toBeNull();
  });

  it("задача «Відповісти клієнту» - лише на питання і зникає після відповіді", async () => {
    await say("q", "Дякую!", ago(0, -120));
    const c = await say("w", "Чи є місця?", ago(0, -120));
    expect(await generateAutoTasks(db)).toBe(1);
    expect(await generateAutoTasks(db)).toBe(0);
    await say("w", "Так, є 3 місця", ago(0, -1), { out: true });
    await generateAutoTasks(db);
    expect((await db.select().from(schema.tasks).where(eq(schema.tasks.clientId, c))).map((t) => t.status)).toEqual(["done"]);
  });
});

describe("наступний крок", () => {
  it("за кожним нашим повідомленням без відповіді пауза довша: 2, 5, 14 днів", async () => {
    const c = await say("s", "Розкажіть про Ісландію", ago(12));
    await say("s", "Ось програма, 28.12", ago(12, 5), { out: true });
    const at = async () => kyivDay((await deal(c)).d.nextStepAt!);
    expect(await at()).toBe(addDays(kyivDay(ago(12, 5)), 2));
    await say("s", "Чи вдалося глянути?", ago(9), { out: true });
    expect(await at()).toBe(addDays(kyivDay(ago(9)), 5));
    await say("s", "Ще актуально?", ago(3), { out: true });
    expect(await at()).toBe(addDays(kyivDay(ago(3)), 14));
    await say("s", "Так, а які дати в лютому?", ago(0, -5));
    const d = (await deal(c)).d;
    expect(d.nextStepAt).toBeNull();
    expect(d.askedAt).not.toBeNull();
  });

  it("крок менеджера тримається до повідомлення в його день; «Зроблено» - нагадати через 2 дні", async () => {
    const c = await say("m", "Хочу в Перу", ago(3));
    await say("m", "Ціна 4 100 €", ago(3, 5), { out: true });
    const id = (await deal(c)).d.id;
    const later = addDays(kyivDay(new Date()), 5);
    await setStep(db, { userId: null }, id, { day: later, text: "Надіслати програму" });
    await say("m", "Добрий день!", ago(0, -30), { out: true });
    let d = (await deal(c)).d;
    expect([kyivDay(d.nextStepAt!), d.nextStepText, d.nextStepAuto]).toEqual([later, "Надіслати програму", false]);
    await setStep(db, { userId: null }, id, { day: kyivDay(new Date()), text: "Подзвонити" });
    await setStep(db, { userId: null }, id, { done: true });
    d = (await deal(c)).d;
    expect([kyivDay(d.nextStepAt!), d.nextStepText, d.nextStepAuto]).toEqual([addDays(kyivDay(new Date()), 2), null, true]);
    // Наступний перегляд не повертає дату назад
    await refreshSignals(db, [c]);
    expect(kyivDay((await deal(c)).d.nextStepAt!)).toBe(addDays(kyivDay(new Date()), 2));
  });

  it("отримувач розсилки, який мовчить, кроку не має", async () => {
    const [cl] = await db.insert(schema.clients).values({ displayName: "Розсилка" }).returning();
    const [acc] = await db.insert(schema.channelAccounts).values({ platform: "instagram", provider: "zernio", externalId: "ig-m", name: "IG" }).returning();
    const [conv] = await db.insert(schema.conversations).values({ channelAccountId: acc!.id, externalId: "mail", kind: "direct", clientId: cl!.id }).returning();
    await db.insert(schema.messages).values({ conversationId: conv!.id, clientId: cl!.id, externalId: "x1", direction: "out", senderType: "native_app", text: "Новий тур за 2 000 €", sentAt: ago(1), source: "zernio", meta: { mailing: true } });
    const main = (await db.query.pipelines.findFirst({ where: eq(schema.pipelines.code, "main") }))!;
    await db.insert(schema.deals).values({ clientId: cl!.id, pipelineId: main.id, stageId: await stageId(db, "main", "in_work"), title: "x" });
    await runSignals(db);
    const d = (await deal(cl!.id)).d;
    expect([d.nextStepAt, d.offeredAt, d.askedAt]).toEqual([null, null, null]);
    expect(d.signalsAt).not.toBeNull();
  });
});

describe("поля з переписки", () => {
  it("напрямок, заїзд і кількість людей; змінене менеджером не чіпаємо", async () => {
    const isl = await direction("iceland");
    const start = addDays(kyivDay(new Date()), 40);
    const [dep] = await db.insert(schema.departures).values({ code: "ISL-1", title: "Ісландія", directionId: isl.id, startDate: start, endDate: addDays(start, 8), seatLimit: 8 }).returning();
    const c = await say("f", "Добрий день! Цікавить Ісландія", ago(0, -60));
    await say("f", `Нас двоє, дати ${start.slice(8)}.${start.slice(5, 7)} підходять`, ago(0, -50));
    let d = (await deal(c)).d;
    expect([d.directionId, d.departureId, d.peopleCount]).toEqual([isl.id, dep!.id, 2]);
    const u = await createUser(db, { userId: null }, { login: "olga", fullName: "Ольга", roleCode: "sales", password: "Password1234" });
    await updateDeal(db, { userId: u.id }, d.id, { departureId: null, peopleCount: 3 });
    await say("f", "Нас четверо", ago(0, -5));
    d = (await deal(c)).d;
    expect([d.departureId, d.peopleCount]).toEqual([null, 3]);
  });
});

describe("«Сплячі»", () => {
  const silent = async (user: string) => {
    const c = await say(user, "Цікавить Перу", ago(45));
    await say(user, "Ось ціна 4 100 €", ago(44), { out: true });
    return c;
  };

  it("30 днів тиші - «Сплячі»; людина написала - угода повертається на свій етап", async () => {
    const c = await silent("z");
    const id = (await deal(c)).d.id;
    await db.transaction(async (tx) => moveDeal(tx, { userId: null }, id, await stageId(tx, "main", "qualification"), { at: ago(43) }));
    const fresh = await say("live", "Привіт", ago(2));
    expect(await runSleeping(db)).toBe(1);
    expect((await deal(c)).stage).toBe("sleeping");
    expect((await deal(fresh)).stage).toBe("new_inquiry");
    expect(await runSleeping(db)).toBe(0);
    await say("z", "Добрий день, ще є місця?", new Date());
    expect((await deal(c)).stage).toBe("qualification");
    expect((await db.select().from(schema.deals).where(eq(schema.deals.clientId, c))).length).toBe(1);
  });

  it("написали ми - «В роботі»; майбутній крок і аванс не дають заснути", async () => {
    const c = await silent("y"), planned = await silent("p"), paid = await silent("r");
    await setStep(db, { userId: null }, (await deal(planned)).d.id, { day: addDays(kyivDay(new Date()), 20), text: "Написати про весну" });
    await db.update(schema.deals).set({ advancePaidAt: ago(40) }).where(eq(schema.deals.clientId, paid));
    expect(await runSleeping(db)).toBe(1);
    expect([(await deal(c)).stage, (await deal(planned)).stage, (await deal(paid)).stage]).toEqual(["sleeping", "in_work", "in_work"]);
    await say("y", "Вітаю! Відкрили нові дати", new Date(), { out: true });
    expect((await deal(c)).stage).toBe("in_work");
  });

  it("догрузили свіжу історію - угода прокидається; після обʼєднання карток переписку перечитуємо", async () => {
    const c = await silent("h");
    await runSleeping(db);
    const [conv] = await db.select().from(schema.conversations).where(eq(schema.conversations.clientId, c));
    await db.insert(schema.messages).values({ conversationId: conv!.id, clientId: c, externalId: "late", direction: "in", senderType: "client", text: "А в березні?", sentAt: ago(10), source: "zernio" });
    expect(await runSleeping(db)).toBe(1);
    expect((await deal(c)).stage).toBe("in_work");
    const other = await say("h2", "Скільки коштує?", ago(1));
    await db.transaction((tx) => mergeClients(tx, { userId: null }, c, other, "manual"));
    expect((await dealsOf(c)).filter((x) => !x.d.deletedAt).every((x) => x.d.signalsAt == null)).toBe(true);
    await runSignals(db);
    expect((await dealsOf(c)).find((x) => !x.d.deletedAt)!.d.askedAt).not.toBeNull();
  });
});

describe("екран «Сьогодні»", () => {
  it("людина лише в одному списку; «відповідь не потрібна», «завтра» прибирають зі списку", async () => {
    await say("t1", "Чи є місця?", ago(0, -90), { name: "Питає" });
    await say("t2", "Цікавить Перу", ago(4)); await say("t2", "Ціна 4 100 €", ago(4, 5), { out: true });
    await say("t3", "Цікавить Перу", ago(4)); await say("t3", "Коли плануєте?", ago(4, 5), { out: true });
    let t = await todayData(db, admin, { mine: false, tasks: true });
    expect([t.asked.total, t.offered.total, t.steps.total]).toEqual([1, 1, 1]);
    expect(t.asked.rows[0]).toMatchObject({ name: "Питає", text: "Чи є місця?", dir: "in", platform: "instagram" });
    expect(await askedCount(db, admin)).toBe(1);
    await setStep(db, { userId: null }, t.asked.rows[0]!.dealId, { noReply: true });
    await setStep(db, { userId: null }, t.offered.rows[0]!.dealId, { day: addDays(kyivDay(new Date()), 1) });
    t = await todayData(db, admin, { mine: false, tasks: true });
    expect([t.asked.total, t.offered.total, t.steps.total]).toEqual([0, 0, 1]);
    expect((await todayData(db, admin, { mine: true, tasks: true })).steps.total).toBe(0);
    await db.execute(sql`select 1`);
  });
});
