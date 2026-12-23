import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import { createUser } from "../src/domain/auth";
import { backupTrouble } from "../src/domain/backup";
import { inviteList, markInvited } from "../src/domain/invite";
import { ingest } from "../src/domain/ingest";
import { deleteQuickReply, quickReplies, saveQuickReply } from "../src/domain/quickReplies";
import { runTelegramTwins } from "../src/domain/telegramTwins";
import { sameCountry } from "../src/lib/countries";
import { addDays, kyivDay } from "../src/lib/kyiv";
import { DEFAULT_ROLES, permissionsSchema } from "../src/lib/permissions";
import { callName, emptySlots, fillTemplate, seatsText, tourDates } from "../src/lib/quickFill";
import { igMessage } from "./helpers";

const role = (code: string) => permissionsSchema.parse(DEFAULT_ROLES.find((r) => r.code === code)!.permissions);
const admin = { id: "00000000-0000-0000-0000-000000000001", permissions: role("admin") };
const sys = { userId: null };
const day = (n: number) => addDays(kyivDay(new Date()), n);
const dir = async (code: string) => (await db.query.directions.findFirst({ where: eq(schema.directions.code, code) }))!;
const say = async (user: string, text: string, o: { out?: boolean; at?: Date; platform?: "instagram" | "telegram" } = {}) =>
  (await ingest(igMessage({ user, name: user, text, out: o.out, at: o.at, ...(o.platform === "telegram" ? { platform: "telegram", provider: "unipile", account: "tg" } : {}) }))).clientId!;

describe("«Кого запросити»", () => {
  it("питали про країну і не купили; без тих, хто їде, їздив, зайнятий на ці дати чи «Поза воронкою»", async () => {
    const isl = await dir("iceland"), peru = await dir("peru");
    const [dep, old, other] = await db.insert(schema.departures).values([
      { code: "I-1", title: "Ісландія зимова", directionId: isl.id, startDate: day(20), endDate: day(27), seatLimit: 8 },
      { code: "I-0", title: "Ісландія минула", directionId: isl.id, startDate: day(-60), endDate: day(-50), seatLimit: 8 },
      { code: "P-1", title: "Перу", directionId: peru.id, startDate: day(25), endDate: day(35), seatLimit: 8 },
    ]).returning();
    const asked = await say("Питала", "Цікавить Ісландія, скільки коштує?");
    const goes = await say("Їде", "Цікавить Ісландія");
    const been = await say("Їздив", "Цікавить Ісландія");
    const busy = await say("Зайнятий", "Цікавить Ісландія");
    const out = await say("Партнер", "Цікавить Ісландія");
    await say("Перуанка", "Цікавить Перу");
    await db.insert(schema.bookings).values([{ clientId: goes, departureId: dep!.id, seats: 2 }, { clientId: been, departureId: old!.id }, { clientId: busy, departureId: other!.id }]);
    await db.update(schema.clients).set({ excludedAt: new Date() }).where(eq(schema.clients.id, out));
    // Kommo: турова воронка тієї ж країни; хто дійшов до авансу - уже купив
    const [k1, k2] = await db.insert(schema.clients).values([{ displayName: "З Kommo" }, { displayName: "Купив у Kommo" }]).returning();
    await db.insert(schema.kommoContactsTable).values([{ contactId: 1, clientId: k1!.id }, { contactId: 2, clientId: k2!.id }]);
    const at = new Date();
    await db.insert(schema.kommoLeadsTable).values([
      { leadId: 1, contactId: 1, pipelineId: 5, pipeline: "Тур_Ісландія", status: "Відправлено програму", createdAt: at, updatedAt: at },
      { leadId: 2, contactId: 2, pipelineId: 5, pipeline: "Тур_Ісландія", status: "Аванс отримано", createdAt: at, updatedAt: at },
      { leadId: 3, contactId: 1, pipelineId: 6, pipeline: "Тур_Перу", status: "Відмова", createdAt: at, updatedAt: at },
    ]);
    const r = await inviteList(db, admin, dep!.id);
    expect(r.free).toBe(6);
    expect(r.rows.map((x) => x.name)).toEqual(["Питала", "З Kommo"]);
    expect(r.rows[0]).toMatchObject({ clientId: asked, match: "direction", lastText: "Цікавить Ісландія, скільки коштує?", invitedAt: null });
    expect(r.rows[1]).toMatchObject({ match: "country", kommo: "Відправлено програму", canWrite: false });
    await markInvited(db, sys, dep!.id, [asked], true);
    expect((await inviteList(db, admin, dep!.id)).rows[0]!.invitedAt).not.toBeNull();
    await markInvited(db, sys, dep!.id, [asked], false);
    expect((await inviteList(db, admin, dep!.id)).rows[0]!.invitedAt).toBeNull();
  });

  it("країна впізнається в назвах напрямків і воронок", () => {
    expect(sameCountry("Ісландія (Кити)", "Тур_Ісландія")).toBe(true);
    expect(sameCountry("Мадейра Новий Рік", "Мадейра + Азори")).toBe(true);
    expect(sameCountry("Доломіти (легкий)", "Доломіти (активний)")).toBe(true);
    expect(sameCountry("Ісландія", "Ірландія")).toBe(false);
    expect(sameCountry("Перу", "Супер тур")).toBe(false);
  });
});

describe("швидкі відповіді", () => {
  it("підставляє імʼя, дати, ціну, місця; без імені звертання зникає; чого немає - видно", () => {
    const v = { "напрямок": "Ісландія", "дати": "28 грудня - 4 січня", "ціна": "2 690 €", "місця": "вільно 3 місця" };
    expect(fillTemplate("{імʼя}, тур «{напрямок}» {дати}: {ціна}, {місця}", { ...v, "імʼя": "Олена" }).text).toBe("Олена, тур «Ісландія» 28 грудня - 4 січня: 2 690 €, вільно 3 місця");
    expect(fillTemplate("{ім'я}, вітаю! Аванс {аванс}", v)).toEqual({ text: "Вітаю! Аванс {аванс}", missing: ["{аванс}"] });
    expect(emptySlots("Ціна {ціна}, а {це} ні")).toEqual(["{ціна}"]);
    expect([callName(null, "Olena Koval"), callName(null, "travel_mom"), callName("Марія", "x"), callName(null, "🌸")]).toEqual(["Olena", null, "Марія", null]);
    expect([tourDates("2026-12-28", "2027-01-04"), tourDates("2027-02-03", "2027-02-10"), seatsText(1), seatsText(3), seatsText(11), seatsText(0)])
      .toEqual(["28 грудня - 4 січня", "3-10 лютого", "вільне 1 місце", "вільно 3 місця", "вільно 11 місць", "вільних місць немає"]);
  });

  it("свої бачить і править лише автор; спільні - керівник відділу; дані заїзду - живі", async () => {
    const mk = async (login: string, code: string) => ({ id: (await createUser(db, sys, { login, fullName: login, roleCode: code, password: "Password1234" })).id, permissions: role(code) });
    const olga = await mk("olga", "sales"), ira = await mk("ira", "sales"), head = await mk("head", "sales_head");
    const input = { title: "Моя", text: "Вітаю!", directionId: null, shared: false };
    const own = await saveQuickReply(db, olga, sys, null, input);
    await expect(saveQuickReply(db, olga, sys, null, { ...input, shared: true })).rejects.toThrow();
    const common = await saveQuickReply(db, head, sys, null, { ...input, title: "Спільна", shared: true });
    const titles = async (u: typeof olga) => (await quickReplies(db, u, {})).items.map((i) => [i.title, i.canEdit]);
    expect(await titles(olga)).toEqual([["Моя", true], ["Спільна", false]]);
    expect(await titles(ira)).toEqual([["Спільна", false]]);
    await expect(deleteQuickReply(db, ira, sys, own.id)).rejects.toThrow();
    await expect(deleteQuickReply(db, olga, sys, common.id)).rejects.toThrow();
    await deleteQuickReply(db, head, sys, common.id);
    const isl = await dir("iceland");
    await db.delete(schema.departures);
    const [dep] = await db.insert(schema.departures).values({ code: "I-1", title: "Ісландія зимова", directionId: isl.id, startDate: "2027-02-03", endDate: "2027-02-10", seatLimit: 8, priceEur: "2690", advanceEur: "500" }).returning();
    const c = await say("Олена", "Цікавить Ісландія");
    await db.insert(schema.bookings).values({ clientId: c, departureId: dep!.id, seats: 5 });
    const [d] = await db.select().from(schema.deals).where(eq(schema.deals.clientId, c));
    const q = await quickReplies(db, olga, { clientId: c, dealId: d!.id });
    expect([q.name, q.directionId]).toEqual(["Олена", isl.id]);
    expect(q.departures[0]!.values).toEqual({ "напрямок": "Ісландія", "дати": "3-10 лютого", "ціна": "2 690 €", "аванс": "500 €", "місця": "вільно 3 місця" });
  });
});

describe("Instagram і Telegram однієї людини", () => {
  it("лише підказка менеджеру: картки не обʼєднуються, відхилена пара не повертається", async () => {
    const t = (min: number) => new Date(Date.now() - 3 * 3600_000 + min * 60_000);
    const ig = await say("Міша", "Скільки коштує Перу?", { at: t(0) });
    const tg = await say("Михайло З", "Добрий день, це 21 WAY", { out: true, at: t(10), platform: "telegram" });
    await say("Міша", "Написали вам у Телеграм", { out: true, at: t(12) });
    const far = await say("Інша", "Напишіть мені в телеграм", { at: t(100) });
    expect(await runTelegramTwins(db)).toBe(1);
    expect(await runTelegramTwins(db)).toBe(1);
    const rows = await db.select().from(schema.duplicateSuggestions);
    expect(rows.length).toBe(1);
    expect([rows[0]!.clientA, rows[0]!.clientB].sort()).toEqual([ig, tg].sort());
    expect(rows[0]!.reason).toContain("Telegram");
    expect((await db.select().from(schema.clients)).every((c) => !c.deletedAt)).toBe(true);
    await db.update(schema.duplicateSuggestions).set({ status: "dismissed" });
    await runTelegramTwins(db);
    expect((await db.select().from(schema.duplicateSuggestions)).map((r) => r.status)).toEqual(["dismissed"]);
    expect(far).toBeTruthy();
  });
});

describe("нічна копія", () => {
  it("проблема, якщо копії немає, вона давня або не вдалася", () => {
    const now = new Date("2026-12-24T08:00:00Z");
    expect(backupTrouble({}, now)).toMatch(/жодного разу/);
    expect(backupTrouble({ okAt: "2026-12-24T01:00:00Z" }, now)).toBeNull();
    expect(backupTrouble({ okAt: "2026-12-22T01:00:00Z" }, now)).toMatch(/більше доби/);
    expect(backupTrouble({ okAt: "2026-12-24T01:00:00Z", failedAt: "2026-12-24T02:00:00Z", error: "x" }, now)).toContain("x");
  });
});
