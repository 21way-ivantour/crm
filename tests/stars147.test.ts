import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db, schema } from "../src/db/client";
import { assertDocumentAccess } from "../src/domain/access";
import { SYSTEM } from "../src/domain/audit";
import { createUser } from "../src/domain/auth";
import { mergeClients, undoMerge } from "../src/domain/clients";
import { boardDeals, dealsStamp } from "../src/domain/deals";
import { addDocuments } from "../src/domain/documents";
import { ingest } from "../src/domain/ingest";
import { addMember, dealMembers, saveMember } from "../src/domain/members";
import { isStarred, listStars, setStar } from "../src/domain/stars";
import { DEFAULT_ROLES } from "../src/lib/permissions";
import { igMessage } from "./helpers";

const admin = DEFAULT_ROLES.find((r) => r.code === "admin")!.permissions;
const person = async (user: string) => (await ingest(igMessage({ user, name: user, text: `Привіт від ${user}` }))).clientId!;
async function manager(login: string, permissions = admin) {
  const u = await createUser(db, SYSTEM, { login, fullName: login, password: "Passw0rd!2026", roleCode: "admin" });
  return { id: u.id, permissions };
}
const dealOf = async (clientId: string) => (await db.query.deals.findFirst({ where: eq(schema.deals.clientId, clientId) }))!;

describe("запис 147: обрані", () => {
  it("зірочка особиста, фільтр дошки показує лише своїх обраних, знята зірочка прибирає людину", async () => {
    const [ann, bob] = [await manager("ann"), await manager("bob")];
    const [a, b] = [await person("a"), await person("b")];
    const board = async (u: typeof ann, starred: boolean) => (await boardDeals(db, u, { filter: starred ? { starred } : {} })).flatMap((c) => c.cards);
    const before = await dealsStamp(db, ann);
    await setStar(db, ann.id, a, true);
    await setStar(db, ann.id, a, true);
    expect(await dealsStamp(db, ann)).not.toBe(before);
    expect((await board(ann, true)).map((c) => c.clientId)).toEqual([a]);
    expect(await board(bob, true)).toEqual([]);
    expect((await board(ann, false)).map((c) => [c.clientId, c.starred]).sort()).toEqual([[a, true], [b, false]].sort());
    expect((await board(bob, false)).every((c) => !c.starred)).toBe(true);
    expect(await listStars(db, ann)).toMatchObject([{ clientId: a, dealId: (await dealOf(a)).id, text: "Привіт від a", dir: "in", platform: "instagram" }]);

    // Угоду закрили давно - обраний однаково видний
    await db.update(schema.deals).set({ status: "lost", closedAt: new Date(Date.now() - 90 * 86400_000) }).where(eq(schema.deals.clientId, a));
    expect((await board(ann, true)).map((c) => c.clientId)).toEqual([a]);

    await setStar(db, ann.id, a, false);
    expect(await board(ann, true)).toEqual([]);
    expect(await listStars(db, ann)).toEqual([]);
  });

  it("роль «лише свої» не бачить у списку людину, яку передали іншому", async () => {
    const u = await manager("own", { ...admin, scope: "own" });
    const a = await person("a");
    await setStar(db, u.id, a, true);
    expect(await listStars(db, u)).toEqual([]);
    await db.update(schema.deals).set({ responsibleUserId: u.id }).where(eq(schema.deals.clientId, a));
    expect(await listStars(db, u)).toHaveLength(1);
  });

  it("обʼєднання картки переносить зірочку, розʼєднання повертає", async () => {
    const u = await manager("ann");
    const [a, b] = [await person("a"), await person("b")];
    await setStar(db, u.id, b, true);
    const m = await mergeClients(db, SYSTEM, a, b, "тест");
    expect((await listStars(db, u)).map((r) => r.clientId)).toEqual([a]);
    await undoMerge(db, SYSTEM, m.id);
    expect(await isStarred(db, u.id, a)).toBe(false);
    expect((await listStars(db, u)).map((r) => r.clientId)).toEqual([b]);
  });
});

describe("запис 146: дорога учасника", () => {
  it("звідки летить, маршрут і квиток - у кожного свої; збереження інших полів їх не стирає", async () => {
    const a = await person("a");
    const deal = await dealOf(a);
    const [dep] = await db.select().from(schema.departures).limit(1);
    await db.update(schema.deals).set({ departureId: dep!.id }).where(eq(schema.deals.id, deal.id));
    const me = await addMember(db, SYSTEM, deal.id, { role: "Сам" });
    const wife = await addMember(db, SYSTEM, deal.id, { name: "Дружина", role: "Дружина" });
    await saveMember(db, SYSTEM, wife.id, { booking: { flyFrom: "Варшава (WAW)", route: "LO 123\nLO 124" } }, { passport: false });
    await saveMember(db, SYSTEM, wife.id, { booking: { comment: "вікно" } }, { passport: false });
    const wifeId = (await db.query.bookings.findFirst({ where: eq(schema.bookings.id, wife.id) }))!.clientId;
    const { ids } = await addDocuments(db, SYSTEM, wifeId, { category: "Квитки", dealId: deal.id, files: [{ data: Buffer.from("png"), name: "маршрут.png", type: "image/png" }] });
    await addDocuments(db, SYSTEM, wifeId, { category: "Договір", dealId: deal.id, files: [{ data: Buffer.from("pdf"), name: "d.pdf", type: "application/pdf" }] });
    const rows = await dealMembers(db, deal.id, { passport: false, contacts: false });
    expect(rows.find((r) => r.id === wife.id)).toMatchObject({ flyFrom: "Варшава (WAW)", route: "LO 123\nLO 124", comment: "вікно", tickets: [{ id: ids[0], fileName: "маршрут.png" }] });
    expect(rows.find((r) => r.id === me.id)).toMatchObject({ flyFrom: null, route: null, tickets: [] });

    // Менеджер угоди відкриває квиток дружини, чужий - ні
    const own = await manager("own", { ...admin, scope: "own" });
    const doc = { clientId: wifeId, dealId: deal.id };
    await expect(assertDocumentAccess(db, own, doc)).rejects.toThrow();
    await db.update(schema.deals).set({ responsibleUserId: own.id }).where(eq(schema.deals.id, deal.id));
    await assertDocumentAccess(db, own, doc);
  });
});
