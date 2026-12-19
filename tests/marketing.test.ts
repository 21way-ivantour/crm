import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import { ingest } from "../src/domain/ingest";
import { markAdvance, moveDeal } from "../src/domain/deals";
import { SYSTEM } from "../src/domain/audit";
import { clientAcquisition, marketingReport } from "../src/domain/marketing";
import { stageId } from "../src/domain/refs";
import { igMessage } from "./helpers";

const day = (d: Date) => d.toISOString().slice(0, 10);

describe("маркетинг і юніт-економіка (записи 77-78)", () => {
  it("витрати, заявки, нові й повторні, броні, CPL, вартість броні і CAC клієнта", async () => {
    const dir = (await db.select().from(schema.directions)).find((d) => d.name.startsWith("Мадейра"))!;
    const now = new Date();
    const t0 = new Date(now.getTime() - 10 * 86400_000), t1 = new Date(now.getTime() - 2 * 86400_000);
    await db.insert(schema.adCatalog).values([
      { adId: "cold1", adName: "Мадейра холод", adsetName: "COLD | Мадейра | UA", campaignName: "Мадейра", audience: "cold", directionId: dir.id },
      { adId: "rt1", adName: "Мадейра ретаргет", adsetName: "RT | Мадейра | UA", campaignName: "Мадейра", audience: "retarget", directionId: dir.id },
    ]);
    await db.insert(schema.adSpendDaily).values([
      { adId: "cold1", day: day(t0), spend: "100.00", impressions: 1000, clicks: 50, reach: 500, conversations: 20 },
      { adId: "cold1", day: day(new Date(t0.getTime() + 86400_000)), spend: "100.00" },
      { adId: "rt1", day: day(t1), spend: "30.00" },
    ]);
    // Анна - нова з холодної, Борис - нова з холодної, потім Анна повертається з ретаргету і бронює
    const a = await ingest(igMessage({ user: "anna", referral: { adId: "cold1", source: "ADS" }, at: t0 }));
    await ingest(igMessage({ user: "borys", referral: { adId: "cold1", source: "ADS" }, at: t0 }));
    const deal = (await db.select().from(schema.deals).where(eq(schema.deals.clientId, a.clientId!)))[0]!;
    await moveDeal(db, SYSTEM, deal.id, await stageId(db, "main", "lost"), { reason: "manual", lostReason: "Думає" }).catch(() => undefined);
    await ingest(igMessage({ user: "anna", referral: { adId: "rt1", source: "ADS" }, at: t1, id: "m-rt" }));
    const open = (await db.select().from(schema.deals).where(eq(schema.deals.clientId, a.clientId!))).find((d) => d.status === "open")!;
    await markAdvance(db, SYSTEM, open.id, { amountEur: "600", paidAt: new Date(t1.getTime() + 3600_000) });
    await db.update(schema.deals).set({ amountEur: "2600" }).where(eq(schema.deals.id, open.id));

    const from = new Date(now.getTime() - 30 * 86400_000), to = new Date(now.getTime() + 86400_000);
    const rep = await marketingReport(db, from, to, "direction");
    const m = rep.rows.find((r) => r.key === dir.id)!;
    expect(m).toMatchObject({ spend: 230, adLeads: 3, newLeads: 2, returningLeads: 1, adBookings: 1 });
    expect(m.cpl).toBeCloseTo(76.67, 1);
    expect(rep.total.costPerBooking).toBe(230);
    expect(rep.total.roas).toBeCloseTo(2600 / 230, 1);
    // Запис 111: метрики кабінету в $ - частота, CTR, ціна переписки; органіка окремо
    expect(rep.total).toMatchObject({ impressions: 1000, clicks: 50, reach: 500, conversations: 20, frequency: 2, ctr: 5 });
    expect(rep.total.costPerConversation).toBe(11.5);
    expect(rep.organic.deals).toBe(0);

    const aud = await marketingReport(db, from, to, "audience", dir.id);
    expect(aud.rows.find((r) => r.key === "cold")).toMatchObject({ spend: 200, adLeads: 2 });
    expect(aud.rows.find((r) => r.key === "retarget")).toMatchObject({ spend: 30, adLeads: 1, returningLeads: 1, adBookings: 1 });

    const acq = await clientAcquisition(db, a.clientId!);
    expect(acq.touches.map((x) => [x.adId, x.cost, x.returning])).toEqual([["cold1", 100, false], ["rt1", 30, true]]);
    expect(acq.bookings[0]).toMatchObject({ cac: 130, touches: 2 });
  });
});

describe("швидке опитування: відбитки дошки й робочого місця", () => {
  it("відбиток змінюється, коли приходить повідомлення, нотатка або угода рухається, і не змінюється без змін", async () => {
    const { dealsStamp } = await import("../src/domain/deals");
    const { feedStamp, addNote } = await import("../src/domain/workspace");
    const admin = { id: "00000000-0000-0000-0000-000000000000", permissions: { scope: "all", pipelines: "*" } } as never;
    const r = await ingest(igMessage({ user: "stamp-user", text: "Привіт" }));
    const f = { pipelineCode: "main", board: true };
    const d1 = await dealsStamp(db, admin, f), s1 = await feedStamp(db, r.clientId!, null);
    expect(await dealsStamp(db, admin, f)).toBe(d1);
    expect(await feedStamp(db, r.clientId!, null)).toBe(s1);
    await new Promise((res) => setTimeout(res, 5));
    await ingest(igMessage({ user: "stamp-user", text: "Ще питання", id: "m-stamp-2" }));
    const s2 = await feedStamp(db, r.clientId!, null);
    expect(s2).not.toBe(s1);
    await addNote(db, SYSTEM, { clientId: r.clientId!, text: "нотатка" });
    expect(await feedStamp(db, r.clientId!, null)).not.toBe(s2);
    const deal = (await db.select().from(schema.deals).where(eq(schema.deals.clientId, r.clientId!)))[0]!;
    const d2 = await dealsStamp(db, admin, f);
    await moveDeal(db, SYSTEM, deal.id, await stageId(db, "main", "qualification"), { reason: "manual" });
    expect(await dealsStamp(db, admin, f)).not.toBe(d2);
  });
});

describe("переписки з дій кабінету (запис 111)", () => {
  it("береться дія messaging_conversation_started у будь-якому форматі", async () => {
    const { conversationsFromActions } = await import("../src/connectors/send");
    expect(conversationsFromActions({ "onsite_conversion.messaging_conversation_started_7d": 12, link_click: 40 })).toBe(12);
    expect(conversationsFromActions([{ action_type: "onsite_conversion.messaging_conversation_started_7d", value: "7" }])).toBe(7);
    expect(conversationsFromActions(null)).toBe(0);
  });
});
