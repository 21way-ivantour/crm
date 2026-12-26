import { afterEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { remote, setRemote } from "../src/connectors/remote";
import type { InsightRow } from "../src/connectors/send";
import { db, schema } from "../src/db/client";
import { adPeople } from "../src/domain/adPeople";
import { runAdSpendSync, syncLiveSpend } from "../src/domain/ads";
import { baseAdName, isGroupAd, resolveAdTwins } from "../src/domain/adTwins";
import { SYSTEM } from "../src/domain/audit";
import { markAdvance } from "../src/domain/deals";
import { ingest } from "../src/domain/ingest";
import { recentChats } from "../src/domain/history";
import { marketingReport, M_GROUPS, spendTimeline } from "../src/domain/marketing";
import { ensurePreview } from "../src/domain/previews";
import { refreshStatus, requestRefresh, runRefresh } from "../src/domain/refresh";
import { saveState } from "../src/domain/syncState";
import { setSecret } from "../src/lib/settings";
import { storage } from "../src/lib/storage";
import { igMessage } from "./helpers";

const original = { ...remote };
afterEach(() => setRemote(original));
const day = (n: number) => new Date(Date.now() - n * 86400_000).toISOString().slice(0, 10);
const ago = (h: number) => new Date(Date.now() - h * 3600_000);
const ad = (adId: string, adName: string, o: Partial<typeof schema.adCatalog.$inferInsert> = {}) =>
  db.insert(schema.adCatalog).values({ adId, adName, adsetId: "s1", adsetName: "COLD | Грузія | UA", campaignId: "c1", campaignName: "Грузія", audience: "cold", platform: "facebook", adAccountId: "act_1", zernioAccountId: "z1", syncedAt: new Date(), ...o });
const live = (adId: string, date: string, spend: number, o: Partial<InsightRow> = {}): InsightRow =>
  ({ adId, adName: adId, adsetId: "s1", adsetName: "COLD | Грузія | UA", campaignId: "c1", campaignName: "Грузія", date, spend, impressions: 100, clicks: 10, reach: 80, conversations: 2, ...o });
const spend = async () => (await db.select().from(schema.adSpendDaily)).map((r) => [r.adId, r.day, Number(r.spend)]).sort();

describe("рядки «_Group_1» у рекламі (запис 151)", () => {
  it("варіант креативу зводиться до основного оголошення: і нові звернення, і вже записані", async () => {
    expect([isGroupAd("Грузія_хінкалі_Group_1"), isGroupAd("Group tour"), baseAdName("Грузія_хінкалі_Group_12")]).toEqual([true, false, "Грузія_хінкалі"]);
    await ad("100", "Грузія_хінкалі");
    await ad("50", "Грузія_хінкалі", { adsetId: "s0", campaignId: "c0", campaignName: "Стара" });
    await db.insert(schema.adSpendDaily).values({ adId: "100", day: day(0), spend: "10.00" });
    const r = await ingest(igMessage({ user: "g1", referral: { adId: "105", adTitle: "Грузія_хінкалі_Group_1", source: "ADS" } }));
    const [t] = await db.select().from(schema.touchpoints).where(eq(schema.touchpoints.clientId, r.clientId!));
    expect(t).toMatchObject({ adId: "100", campaignName: "Грузія", inquiryType: "ad_cold" });
    expect(t!.raw).toMatchObject({ groupAdId: "105" });

    // Записане до цієї правки
    const old = await ingest(igMessage({ user: "g2", referral: { adId: "100", source: "ADS" } }));
    await db.update(schema.touchpoints).set({ adId: "106", adTitle: "Грузія_хінкалі_Group_1", campaignId: null, campaignName: null, raw: {} }).where(eq(schema.touchpoints.clientId, old.clientId!));
    setRemote({ zernioAdLive: async () => null });
    expect(await resolveAdTwins(async () => null)).toBe(1);
    expect(await resolveAdTwins(async () => null)).toBe(0);
    const rep = await marketingReport(db, ago(24), ago(-1), "ad");
    expect(rep.rows.filter((x) => x.adLeads)).toMatchObject([{ key: "100", adLeads: 2, spend: 10 }]);
  });
});

describe("«Оновити дані» (запис 151)", () => {
  it("витрати беруться з кабінету наживо, новий креатив додається, копія посередника свіжі дні не затирає", async () => {
    await setSecret("ZERNIO_API_KEY", "k", null);
    await ad("100", "Грузія_хінкалі", { zernioId: "z100", status: "active" });
    await db.insert(schema.adSpendDaily).values({ adId: "100", day: day(1), spend: "5.00" });
    setRemote({
      zernioInsightsDaily: async () => [live("100", day(1), 9), live("100", day(0), 4), live("105", day(0), 1, { adName: "Грузія_хінкалі_Group_1" }), live("200", day(0), 7, { adName: "Новий" })],
      zernioAdDaily: async () => [{ date: day(1), spend: 5, impressions: 1, clicks: 1, reach: 1, conversations: 0 }, { date: day(20), spend: 3, impressions: 1, clicks: 1, reach: 1, conversations: 0 }],
    });
    expect(await syncLiveSpend()).toMatchObject({ ads: 2, accounts: 1, failed: 0, error: null });
    expect(await spend()).toEqual([["100", day(0), 5], ["100", day(1), 9], ["200", day(0), 7]].sort());
    expect(await db.query.adCatalog.findFirst({ where: eq(schema.adCatalog.adId, "200") })).toMatchObject({ adName: "Новий", audience: "cold", campaignName: "Грузія" });
    await runAdSpendSync();
    expect(await spend()).toContainEqual(["100", day(1), 9]);
    expect(await spend()).toContainEqual(["100", day(20), 3]);
  });

  it("порожня відповідь кабінету - помилка, а не нульові витрати", async () => {
    await setSecret("ZERNIO_API_KEY", "k", null);
    await ad("100", "А");
    await db.insert(schema.adSpendDaily).values({ adId: "100", day: day(1), spend: "5.00" });
    setRemote({ zernioInsightsDaily: async () => [] });
    expect(await syncLiveSpend()).toMatchObject({ accounts: 0, failed: 1 });
    expect(await spend()).toEqual([["100", day(1), 5]]);
  });

  it("кнопка питає всі підключення; одне не відповіло - решта оновлюється; друге натискання одразу нічого не запускає", async () => {
    await setSecret("ZERNIO_API_KEY", "k", null);
    await db.insert(schema.channelAccounts).values({ platform: "instagram", provider: "zernio", externalId: "ig-1", name: "IG" });
    await ad("100", "А", { zernioId: null });
    let chats = 0;
    setRemote({ zernioAds: async () => ({ items: [], more: false }) as never, zernioInsightsDaily: async () => [live("100", day(0), 4)], zernioConversations: async () => { chats++; throw new Error("не відповідає"); }, eurRate: async () => 1 as never });
    expect(await runRefresh()).toBe(false);
    expect((await requestRefresh("Олена")).running).toBe(true);
    expect(await runRefresh(1000)).toBe(true);
    const st = await refreshStatus();
    expect(st).toMatchObject({ running: false, by: "Олена" });
    expect(st.sources.map((s) => [s.key, s.state])).toEqual([["ads", "ok"], ["zernio", "error"]]);
    expect(await spend()).toEqual([["100", day(0), 4]]);
    await requestRefresh("Олена");
    expect(await runRefresh()).toBe(false);
    expect(chats).toBe(1);
    await saveState(db, "refresh", {});
    expect((await requestRefresh("Олена")).running).toBe(true);
  });
});

describe("люди за цифрами реклами (запис 151)", () => {
  it("у списку стільки ж людей, скільки заявок у звіті - для кампанії, групи, креативу й аудиторії", async () => {
    await ad("100", "Хінкалі");
    await ad("200", "Гори", { adsetId: "s2", adsetName: "RT | Грузія | UA", audience: "retarget" });
    await db.insert(schema.adSpendDaily).values({ adId: "100", day: day(1), spend: "10.00" });
    const a = await ingest(igMessage({ user: "a", name: "Анна", text: "Скільки коштує?", at: ago(5), referral: { adId: "100", source: "ADS" } }));
    await ingest(igMessage({ user: "a", text: "2 690 €", at: ago(4), out: true }));
    await ingest(igMessage({ user: "b", name: "Борис", at: ago(3), referral: { adId: "100", source: "ADS" } }));
    await ingest(igMessage({ user: "c", name: "Віра", at: ago(2), referral: { adId: "200", source: "ADS" } }));
    await ingest(igMessage({ user: "d", name: "Органіка", at: ago(2) }));
    const [deal] = await db.select().from(schema.deals).where(eq(schema.deals.clientId, a.clientId!));
    await markAdvance(db, SYSTEM, deal!.id, { amountEur: "600", paidAt: ago(1) });
    const from = ago(48), to = ago(-1);
    for (const group of M_GROUPS) {
      const rep = await marketingReport(db, from, to, group);
      for (const r of rep.rows) {
        const people = await adPeople(db, { from, to, group, key: r.key });
        expect([group, r.key, people.filter((p) => p.isLead).length]).toEqual([group, r.key, r.adLeads]);
      }
    }
    const list = await adPeople(db, { from, to, group: "ad", key: "100" });
    expect(list.map((p) => p.name)).toEqual(["Борис", "Анна"]);
    expect(list[1]).toMatchObject({ qualified: true, sent: 1, received: 1, replyMinutes: 60, lastText: "2 690 €", lastOut: true, returning: false });
    expect(list[1]!.advanceAt).not.toBeNull();
    expect(await adPeople(db, { from, to, group: "ad", key: "100", scope: sql`clients.responsible_user_id is not null` })).toEqual([]);
  });
});

describe("доводка за живими даними (запис 152)", () => {
  it("«чатів з новим» - лише ті, де в посередника є новіші повідомлення", async () => {
    await db.insert(schema.channelAccounts).values({ platform: "instagram", provider: "zernio", externalId: "ig-1", name: "IG" });
    const item = (id: string, at: Date) => ({ id, participantId: `p-${id}`, participantName: "Анна", updatedTime: at.toISOString() });
    setRemote({ zernioConversations: async () => ({ items: [item("c1", ago(1)), item("c2", ago(2))], next: null }) });
    expect((await recentChats(["zernio"])).found).toBe(2);
    await db.update(schema.conversations).set({ historySyncedAt: new Date(), lastMessageAt: ago(1) });
    expect((await recentChats(["zernio"])).found).toBe(0);
    setRemote({ zernioConversations: async () => ({ items: [item("c1", new Date()), item("c2", ago(2))], next: null }) });
    expect((await recentChats(["zernio"])).found).toBe(1);
  });

  it("чат, де догрузка вже нічого не знайшла, не тягнеться щоразу знову; свіже повідомлення і невдала догрузка - тягнуться", async () => {
    await db.insert(schema.channelAccounts).values({ platform: "instagram", provider: "zernio", externalId: "ig-1", name: "IG" });
    let at = ago(1);
    setRemote({ zernioConversations: async () => ({ items: [{ id: "c1", participantId: "p1", participantName: "Анна", updatedTime: at.toISOString() }], next: null }) });
    expect((await recentChats(["zernio"])).found).toBe(1);
    const synced = (patch: Partial<typeof schema.conversations.$inferInsert>) => db.update(schema.conversations).set({ historySyncedAt: new Date(), historyAttempts: 0, lastMessageAt: ago(5), ...patch });
    await synced({});
    expect((await recentChats(["zernio"])).found).toBe(0);
    await synced({ historyAttempts: 5 });
    expect((await recentChats(["zernio"])).found).toBe(1);
    at = new Date(); await synced({});
    expect((await recentChats(["zernio"])).found).toBe(1);
  });

  it("Telegram: час останнього повідомлення числом (секунди) читається як час, а не як «щойно»", async () => {
    await db.insert(schema.channelAccounts).values({ platform: "telegram", provider: "unipile", externalId: "tg-1", name: "TG" });
    let at = ago(5);
    setRemote({ unipileChats: async () => ({ items: [{ id: "t1", type: "1to1", name: "Анна", user_id: "u1", last_message_timestamp: Math.floor(+at / 1000) }], next: null }) });
    expect((await recentChats(["unipile"])).found).toBe(1);
    await db.update(schema.conversations).set({ historySyncedAt: new Date(), historyAttempts: 0, lastMessageAt: ago(5) });
    expect((await recentChats(["unipile"])).found).toBe(0);
    at = new Date();
    expect((await recentChats(["unipile"])).found).toBe(1);
  });

  it("сума стовпчиків по днях дорівнює «Заявкам»: день за Києвом, прибрані з CRM не рахуються", async () => {
    await ad("100", "А");
    const from = new Date("2026-11-27T00:00:00+02:00"), to = new Date("2026-11-29T00:00:00+02:00");
    for (const [u, at] of [["t1", "2026-11-27T00:30:00+02:00"], ["t2", "2026-11-28T23:30:00+02:00"], ["t3", "2026-11-28T12:00:00+02:00"]] as const) {
      const r = await ingest(igMessage({ user: u, referral: { adId: "100", source: "ADS" } }));
      await db.update(schema.touchpoints).set({ occurredAt: new Date(at) }).where(eq(schema.touchpoints.clientId, r.clientId!));
      if (u === "t3") await db.update(schema.clients).set({ excludedAt: new Date() }).where(eq(schema.clients.id, r.clientId!));
    }
    expect((await spendTimeline(db, from, to)).map((d) => [d.day, d.leads])).toEqual([["2026-11-27", 1], ["2026-11-28", 1]]);
    expect((await marketingReport(db, from, to, "ad")).total.adLeads).toBe(2);
  });

  it("пост реклами без картинки від Instagram показує креатив із довідника", async () => {
    await ad("100", "А", { thumbnailUrl: "https://example.invalid/t.jpg", igMediaId: "1800" });
    await db.insert(schema.mediaPreviews).values({ key: "ad:100", status: "ok", mime: "image/webp", sizeBytes: 3, storageKey: await storage().put(Buffer.from("img"), { ext: "webp" }) });
    const share = async (user: string, meta: Record<string, unknown>, referral?: { adId: string; source: string }) => {
      const r = await ingest(igMessage({ user, ...(referral ? { referral } : {}) }));
      const [m] = await db.update(schema.messages).set({ meta }).where(eq(schema.messages.clientId, r.clientId!)).returning();
      const [a] = await db.insert(schema.attachments).values({ messageId: m!.id, clientId: r.clientId, kind: "image", mime: "image/webp", status: "remote" }).returning();
      return `att:${a!.id}`;
    };
    const byPost = await share("s1", { share: "post", shareIds: ["1800"] });
    const byTouch = await share("s2", { share: "post" }, { adId: "100", source: "ADS" });
    const other = await share("s3", { share: "post", shareIds: ["9"] });
    // Невдала спроба до цієї правки не заважає
    await db.insert(schema.mediaPreviews).values({ key: byPost, status: "failed" });
    expect([(await ensurePreview(db, byPost)).status, (await ensurePreview(db, byTouch)).status, (await ensurePreview(db, other)).status]).toEqual(["ok", "ok", "failed"]);
  });
});
