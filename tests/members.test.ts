import { afterEach, describe, expect, it, vi } from "vitest";
import { eq, isNull } from "drizzle-orm";
import ExcelJS from "exceljs";
import { db, schema } from "../src/db/client";
import { SYSTEM } from "../src/domain/audit";
import { importBookingSheet, readWorkbook } from "../src/domain/bookings";
import { addMember, dealMembers, departureTravellers, saveMember } from "../src/domain/members";
import { autoLinkClients } from "../src/domain/autolink";
import { ingest } from "../src/domain/ingest";
import { runKommoImport, startKommoImport } from "../src/domain/kommo";
import { setSecret } from "../src/lib/settings";
import { igMessage } from "./helpers";
import { setSender, realSender } from "../src/connectors/send";
import { sendFileNow } from "../src/domain/outbound";
import { createUser } from "../src/domain/auth";
import { DEFAULT_ROLES, permissionsSchema } from "../src/lib/permissions";

async function sheet() {
  const wb = new ExcelJS.Workbook();
  const add = (name: string, head: string[], rows: unknown[][]) => { const ws = wb.addWorksheet(name); ws.addRow(head); rows.forEach((r) => ws.addRow(r)); };
  add("Тури", ["№", "Напрямок", "Початок", "Завершення", "Ліміт", "Вартість, €", "А"], [[1, "Перу", new Date("2027-10-19"), new Date("2027-10-29"), 10, 2600, "Перу 19–29 жовтня 2027"]]);
  add("Бронювання", ["№ договору", "Дата договору", "№ виїзду", "П.І.Б туриста", "Телефон", "Телеграм", "Вартість, €", "Аванс план, €", "2-й план, €", "2-й строк",
    "Статус", "Подали на візу", "Візу отримано", "Проживання (з ким)", "Код клієнта", "Код запису", "Код дорослого"], [
    ["201", new Date("2026-12-05"), 1, "Мама Олена", "+380501112233", "@mama_tg", 2600, 600, 1000, new Date("2027-06-01"), "Очікує оплати", "Ми подали", true, "з донькою", "К1", "Р1", null],
    ["201", new Date("2026-12-05"), 1, "Донька Марія", "+380501112233", "-", 0, null, null, null, "Дитина", "Ми подали", false, null, "К2", "Р2", "Р1"],
  ]);
  return readWorkbook(Buffer.from(await wb.xlsx.writeBuffer()));
}

afterEach(() => { vi.unstubAllGlobals(); });

describe("учасники поїздки, автозвʼязка, Kommo (записи 62-76)", () => {
  it("дитина - в угоді батьків, поля візи й плану оплат з таблиці; учасник додається і редагується в угоді", async () => {
    await importBookingSheet(db, SYSTEM, await sheet());
    const deals = await db.select().from(schema.deals).where(isNull(schema.deals.deletedAt));
    expect(deals).toHaveLength(1);
    const dep = (await db.select().from(schema.departures)).find((d) => !d.code.startsWith("crm-"))!;
    const rows = await departureTravellers(db, dep.id, { passport: true, contacts: true });
    expect(rows).toHaveLength(2);
    const mama = rows.find((r) => r.name === "Мама Олена")!;
    expect(mama).toMatchObject({ visaSubmitted: "Ми подали", visaReceived: true, accommodation: "з донькою", dealClientId: deals[0]!.clientId });
    expect(mama.plan?.second).toEqual({ amount: 1000, due: "2027-06-01" });
    expect(rows.find((r) => r.name === "Донька Марія")).toMatchObject({ status: "Дитина", payerName: "Мама Олена", dealId: deals[0]!.id });

    const b = await addMember(db, SYSTEM, deals[0]!.id, { name: "Тато Петро", role: "Чоловік", phone: "+380671234567" });
    await saveMember(db, SYSTEM, b.id, { passport: { series: "FA", number: "123456", validUntil: "2027-01-10" }, booking: { visaSubmitted: "Подався сам", role: "Чоловік" } }, { passport: true });
    const members = await dealMembers(db, deals[0]!.id, { passport: true, contacts: true });
    expect(members).toHaveLength(3);
    expect(members.find((m) => m.name === "Тато Петро")).toMatchObject({ visaSubmitted: "Подався сам", passportValidUntil: "2027-01-10", passport: { series: "FA", number: "123456" } });
    const hidden = await dealMembers(db, deals[0]!.id, { passport: false, contacts: false });
    expect(hidden.every((m) => m.passport === null && m.phone === null)).toBe(true);
  });

  it("автозвʼязка: людина з таблиці і її Telegram-переписка - одна картка; дитину з телефоном батьків не склеюємо", async () => {
    await importBookingSheet(db, SYSTEM, await sheet());
    const r = await ingest(igMessage({ user: "tg-1", username: "mama_tg", name: "Olena", platform: "telegram", provider: "unipile", account: "tg-acc" }));
    expect(r).toBeTruthy();
    const res = await autoLinkClients(db);
    expect(res.merged).toBe(1);
    const alive = await db.select().from(schema.clients).where(isNull(schema.clients.deletedAt));
    expect(alive.map((c) => c.displayName).sort()).toEqual(["Донька Марія", "Мама Олена"]);
    const mama = alive.find((c) => c.displayName === "Мама Олена")!;
    const ids = await db.select().from(schema.channelIdentities).where(eq(schema.channelIdentities.clientId, mama.id));
    expect(ids).toHaveLength(1);
  });

  it("Kommo: угоди «Головної воронки» стають угодами з етапом і кваліфікацією, клієнт знаходиться за телефоном", async () => {
    await setSecret("KOMMO_TOKEN", "test-token", null);
    await ingest(igMessage({ user: "ig-9", username: "ira", name: "Ira", phone: "+380931112233" }));
    const now = Math.floor(Date.now() / 1000);
    const routes: Record<string, unknown> = {
      "/leads/pipelines/13197775": { name: "Головна воронка", _embedded: { statuses: [{ id: 1, name: "Кваліфікований лід", sort: 1, type: 0 }, { id: 2, name: "Нові клієнти", sort: 0, type: 0 }] } },
      "/users": { _embedded: { users: [{ id: 7, name: "Анна" }] } },
      "/leads?": { _embedded: { leads: [
        { id: 11, name: "Ірина Японія", price: 0, status_id: 1, pipeline_id: 13197775, responsible_user_id: 7, created_at: now - 86400 * 3, updated_at: now - 3600, closed_at: null, _embedded: { contacts: [{ id: 501, is_main: true }] } },
        { id: 12, name: "Старий лід", price: 0, status_id: 143, pipeline_id: 13197775, responsible_user_id: 7, created_at: now - 86400 * 400, updated_at: now - 86400 * 390, closed_at: now - 86400 * 390, _embedded: { contacts: [{ id: 502 }] } },
      ] } },
      "/contacts?": { _embedded: { contacts: [
        { id: 501, name: "Ірина Коваль", created_at: now, custom_fields_values: [{ field_id: 1, field_code: "PHONE", values: [{ value: "+38 093 111 22 33" }] }] },
        { id: 502, name: "Петро", created_at: now, custom_fields_values: [{ field_id: 2, field_name: "Telegram", values: [{ value: "@petro" }] }] },
      ] } },
    };
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const path = url.replace(/^https:\/\/[^/]+\/api\/v4/, "");
      const key = Object.keys(routes).find((k) => path.startsWith(k));
      return new Response(JSON.stringify(key ? routes[key] : {}), { status: 200, headers: { "content-type": "application/json" } });
    }));
    await startKommoImport(null);
    expect(await runKommoImport()).toBe(2);
    const job = (await db.select().from(schema.kommoJobs))[0]!;
    expect(job).toMatchObject({ status: "done", leads: 2, clientsLinked: 1, clientsCreated: 1 });
    const deals = await db.select().from(schema.deals).where(isNull(schema.deals.deletedAt));
    const ira = (await db.select().from(schema.clients)).find((c) => c.displayName === "Ira" || c.displayName === "Ірина Коваль")!;
    const iraDeals = deals.filter((d) => d.clientId === ira.id);
    expect(iraDeals).toHaveLength(1);
    expect((iraDeals[0]!.customFields as { kommo: { qualified: boolean; leadId: number } }).kommo).toMatchObject({ leadId: 11, qualified: true });
    const old = deals.find((d) => (d.customFields as { kommo?: { leadId: number } }).kommo?.leadId === 12)!;
    expect(old.status).toBe("lost");
    // Повторний запуск - без дублів
    await startKommoImport(null);
    await runKommoImport();
    expect((await db.select().from(schema.deals).where(isNull(schema.deals.deletedAt))).length).toBe(deals.length);
  });

  it("файл клієнту йде через посередника, у CRM лишається лише запис про нього", async () => {
    const r = await ingest(igMessage({ user: "u-f", username: "filer" }));
    const conv = (await db.query.conversations.findFirst({ where: eq(schema.conversations.clientId, r.clientId!) }))!;
    let got: { name: string; caption: string | null } | null = null;
    setSender({ send: async () => ({ externalId: "x" }), sendFile: async (i) => { got = { name: i.file.name, caption: i.caption }; return { externalId: "file-1", url: "https://cdn.example/f.pdf" }; } });
    const u = await createUser(db, { userId: null }, { login: "boss2", fullName: "Адмін", roleCode: "admin", password: "Password1234" });
    const perms = permissionsSchema.parse(DEFAULT_ROLES[0]!.permissions);
    const m = await sendFileNow({ id: u.id, permissions: perms }, conv.id, { data: Buffer.from("%PDF-1.4"), name: "Програма.pdf", type: "application/pdf" }, "Програма туру", "k-123456789");
    setSender(realSender);
    expect(got).toEqual({ name: "Програма.pdf", caption: "Програма туру" });
    expect(m).toMatchObject({ direction: "out", text: "Програма туру", externalId: "file-1" });
    const att = await db.select().from(schema.attachments).where(eq(schema.attachments.messageId, m.id));
    expect(att).toEqual([expect.objectContaining({ kind: "file", status: "remote", fileName: "Програма.pdf", storageKey: null })]);
  });
});
