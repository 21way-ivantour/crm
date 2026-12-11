import { afterEach, describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import { ingest } from "../src/domain/ingest";
import { parseZernio, zernioReferral } from "../src/connectors/zernio";
import { parseUnipile, verifyUnipile } from "../src/connectors/unipile";
import { clearChatCache, remote, setRemote } from "../src/connectors/remote";
import { backfillConversation, runHistoryBackfill, runSyncJobs, startAccountSync } from "../src/domain/history";
import { storeEvent, processEvent } from "../src/domain/events";
import { isAdReferral } from "../src/domain/touchpoints";
import { shareRefs } from "../src/connectors/zernio";
import { catalogRow, matchSharedPosts, syncAdCatalog } from "../src/domain/ads";
import { setSecret } from "../src/lib/settings";
import { dealsOf, dealTags, igMessage } from "./helpers";

const original = { ...remote };
afterEach(() => { setRemote(original); clearChatCache(); });

const acc = { accountId: "ig-acc-1", profileId: "pr1" };
async function zernio(body: Record<string, unknown>) {
  const id = await storeEvent("zernio", String(body.id), String(body.event), body);
  return processEvent(id!);
}
async function unipile(body: Record<string, unknown>) {
  const id = await storeEvent("unipile", String(body.id), String(body.type), body);
  return processEvent(id!);
}
const clientOf = async (ext: string) => (await db.query.channelIdentities.findFirst({ where: eq(schema.channelIdentities.externalUserId, ext) }))!.clientId;

describe("реклама з Zernio (запис 39)", () => {
  it("metadata.ad і ads_context_data дають рекламне джерело з кампанією, групою і превʼю", () => {
    const r = zernioReferral({
      message: { id: "m1" },
      metadata: {
        referral: { source: "ADS", type: "OPEN_THREAD", ref: null, ads_context_data: { ad_title: "Грузія 2027", photo_url: "https://scontent.example/ad.jpg", post_id: "p77" } },
        ad: { adId: "120001", name: "Грузія | відео", campaignName: "Грузія весна", adSetName: "COLD | Грузія | UA", synced: true },
      },
    });
    expect(r?.adId).toBe("120001");
    expect(r?.adTitle).toBe("Грузія 2027");
    expect(r?.campaignName).toBe("Грузія весна");
    expect(r?.adsetName).toBe("COLD | Грузія | UA");
    expect((r?.raw as any).preview.photoUrl).toBe("https://scontent.example/ad.jpg");
    expect(isAdReferral(r)).toBe(true);
  });

  it("посилання ig.me (OPEN_THREAD без реклами) - не реклама", () => {
    const r = zernioReferral({ metadata: { referral: { source: "SHORTLINK", type: "OPEN_THREAD", ref: "bio" } } });
    expect(isAdReferral(r)).toBe(false);
  });

  it("картка розмови з adAttribution перекласифікує органіку в рекламу після догрузки", async () => {
    await zernio({ id: "e1", event: "message.received", account: acc,
      conversation: { id: "cg1", participantId: "701", participantName: "Ірина" },
      message: { id: "m1", conversationId: "cg1", platform: "instagram", direction: "incoming", text: "Хочу в Грузію", sentAt: new Date().toISOString(), sender: { id: "701", name: "Ірина" } } });
    const clientId = await clientOf("701");
    let [d] = await dealsOf(clientId);
    expect(d!.d.inquiryType).toBe("organic");
    setRemote({
      zernioCard: async () => ({ id: "701", name: "Ірина", username: "iryna", picture: null, platform: "instagram", raw: {},
        referral: zernioReferral({ adAttribution: { adId: "555", name: "Грузія", campaignName: "Грузія", adSetName: "COLD | Грузія | UA" } }) }),
      zernioMessages: async () => ({ items: [], next: null }),
    });
    const conv = await db.query.conversations.findFirst({ where: eq(schema.conversations.externalId, "cg1") });
    const account = await db.query.channelAccounts.findFirst({ where: eq(schema.channelAccounts.id, conv!.channelAccountId) });
    await backfillConversation(conv!, account!);
    [d] = await dealsOf(clientId);
    expect(d!.d.inquiryType).toBe("ad_cold");
    const tags = await dealTags(d!.d.id);
    expect(tags).toContain("cold");
    expect(tags).not.toContain("organic");
  });
});

describe("минула переписка (записи 40-41)", () => {
  it("менеджер відповів у незнайомій розмові, а клієнт писав раніше - угода стає вхідним зверненням", async () => {
    const t0 = new Date(Date.now() - 3 * 3600_000);
    await zernio({ id: "e-out", event: "message.sent", account: acc,
      conversation: { id: "ch1", participantId: "801", participantName: "@oleh", participantUsername: "oleh" },
      message: { id: "zm-out", platformMessageId: "mid-out", conversationId: "ch1", platform: "instagram", direction: "outgoing", text: "Добрий день! Так, є місця", sentVia: "human", sentAt: new Date().toISOString() } });
    const clientId = await clientOf("801");
    let [d] = await dealsOf(clientId);
    expect(d!.d.inquiryType).toBe("outbound");
    setRemote({
      zernioCard: async () => ({ id: "801", name: "Олег", username: "oleh", picture: null, platform: "instagram", raw: {}, referral: null }),
      zernioMessages: async () => ({
        items: [
          { id: "mid-out", direction: "outgoing", message: "Добрий день! Так, є місця", sentAt: new Date().toISOString(), sentVia: "human" },
          { id: "mid-in", direction: "incoming", message: "Чи є місця на Мадейру?", sentAt: t0.toISOString(), senderId: "801", senderName: "Олег",
            attachments: [{ type: "image", originalType: "ig_story", url: "https://cdn.example/story.jpg" }], storyReply: { id: "s1" } },
        ], next: null,
      }),
    });
    await runHistoryBackfill(0); // нічого - розмова ще занадто нова для фонової догрузки
    const conv = await db.query.conversations.findFirst({ where: eq(schema.conversations.externalId, "ch1") });
    const account = await db.query.channelAccounts.findFirst({ where: eq(schema.channelAccounts.id, conv!.channelAccountId) });
    expect(await backfillConversation(conv!, account!)).toBe(2);
    [d] = await dealsOf(clientId);
    expect(d!.d.inquiryType).toBe("organic");
    expect(await dealTags(d!.d.id)).not.toContain("outbound");
    const msgs = await db.select().from(schema.messages).where(eq(schema.messages.conversationId, conv!.id));
    expect(msgs).toHaveLength(2); // відповідь менеджера не задублювалась
    const story = msgs.find((m) => m.direction === "in")!;
    expect((story.meta as any).story).toBe("reply");
    const atts = await db.select().from(schema.attachments).where(eq(schema.attachments.messageId, story.id));
    expect(atts[0]!.status).toBe("remote");
    expect(atts[0]!.originalUrl!.startsWith("zernio://")).toBe(true);
    expect((await db.query.conversations.findFirst({ where: eq(schema.conversations.id, conv!.id) }))!.historySyncedAt).not.toBeNull();
  });

  it("повне завантаження Telegram: розмови зі списку, і свіжа, і давня - з угодою, канали пропускаються", async () => {
    const [account] = await db.insert(schema.channelAccounts).values({ provider: "unipile", platform: "telegram", externalId: "acc_tg1", name: "Telegram Іван" }).returning();
    const now = Date.now();
    setRemote({
      unipileChats: async () => ({
        items: [
          { id: "chat-new", type: "1to1", is_group: false, name: "Анна", user_id: "u-anna", last_message_timestamp: new Date(now - 86400_000).toISOString() },
          { id: "chat-old", type: "1to1", is_group: false, name: "Петро", user_id: "u-petro", last_message_timestamp: new Date(now - 200 * 86400_000).toISOString() },
          { id: "chan", type: "channel", is_channel: true, name: "Новини" },
        ], next: null,
      }),
      unipileMessages: async (_a: string, chat: string) => ({
        items: chat === "chan" ? [] : chat === "chat-new"
          ? [{ id: "t2", chat_id: "chat-new", is_sender: true, text: "Так, надішлю програму", timestamp: new Date(now - 86400_000).toISOString(), attachments: [] },
            { id: "t1", chat_id: "chat-new", is_sender: false, sender_id: "u-anna", sender: { id: "u-anna", display_name: "Анна" }, text: "Добрий день, цікавить Ісландія", timestamp: new Date(now - 2 * 86400_000).toISOString(),
              attachments: [{ id: "att1", type: "img", mimetype: "image/jpeg" }] }]
          : [{ id: "p1", chat_id: "chat-old", is_sender: false, sender_id: "u-petro", text: "Дякую за тур!", timestamp: new Date(now - 200 * 86400_000).toISOString(), attachments: [] }],
        next: null,
      }),
    });
    await startAccountSync(account!.id, null);
    await runSyncJobs();
    const job = await db.query.syncJobs.findFirst();
    expect(job!.status).toBe("done");
    expect(job!.chatsFound).toBe(2);
    await db.update(schema.conversations).set({ createdAt: new Date(now - 60_000) });
    expect(await runHistoryBackfill(10)).toBe(2);
    expect(await db.query.conversations.findFirst({ where: eq(schema.conversations.externalId, "chan") })).toBeUndefined();
    const anna = await clientOf("u-anna");
    const [d] = await dealsOf(anna);
    expect(d!.d.inquiryType).toBe("organic");
    expect(d!.stage).toBe("in_work");
    // Telegram - без обмеження давності (запис 61)
    expect(await dealsOf(await clientOf("u-petro"))).toHaveLength(1);
    // Повторний список чатів: у Анни новіше повідомлення, ніж у CRM - розмова стає в чергу на догрузку лише нового
    await db.update(schema.syncJobs).set({ status: "done", createdAt: new Date(now - 7 * 3600_000) });
    setRemote({ unipileChats: async () => ({ items: [{ id: "chat-new", type: "1to1", name: "Анна", user_id: "u-anna", last_message_timestamp: new Date().toISOString() }], next: null }) });
    await startAccountSync(account!.id, null);
    await runSyncJobs();
    const annaConv = await db.query.conversations.findFirst({ where: eq(schema.conversations.externalId, "chat-new") });
    expect(annaConv!.historySyncedAt).toBeNull();
    expect(annaConv!.historyAttempts).toBe(-1);
    const msgs = await db.select().from(schema.messages).where(eq(schema.messages.clientId, anna));
    expect(msgs).toHaveLength(2);
    expect((await db.query.clients.findFirst({ where: eq(schema.clients.id, anna) }))!.avatarUrl).toBe("/api/media/tg-avatar/acc_tg1/u-anna");
  });
});

describe("Unipile v2 (запис 40)", () => {
  it("підпис вебхука v2 перевіряється", () => {
    const raw = JSON.stringify({ id: "evt_1", type: "message.new" });
    const t = "1765440000";
    const sig = createHmac("sha256", "sek").update(`${t}.${raw}`).digest("hex");
    const h = new Headers({ "unipile-signature": `t=${t},v0=${sig}` });
    expect(verifyUnipile(raw, h, new URL("https://x/api/webhooks/unipile"), "sek")).toBe(true);
    expect(verifyUnipile(raw + " ", h, new URL("https://x/api/webhooks/unipile"), "sek")).toBe(false);
  });

  it("повідомлення менеджера з телефону в новому чаті: співрозмовник береться з Unipile, група не стає угодою", async () => {
    setRemote({
      unipileChat: async (_a: string, chat: string) => chat === "grp"
        ? { kind: "group" as const, title: "Ісландія березень", counterpart: null }
        : { kind: "direct" as const, title: "Ольга", counterpart: { id: "u-olha", name: "Ольга", username: "olha_t", picture: null, phone: null } },
    });
    const ev = (id: string, chat: string, isSender: boolean, text: string) => ({
      id, type: "message.new", account_id: "acc_tg2", account_provider: "TELEGRAM", account_name: "Марія",
      payload: { object: "Message", id: `m-${id}`, chat_id: chat, is_sender: isSender, sender_id: isSender ? "me" : "u-x", sender: { id: isSender ? "me" : "u-x", display_name: "Хтось" }, text, timestamp: new Date().toISOString(), attachments: [] },
    });
    await unipile(ev("e1", "dm1", true, "Вітаю, Ольго! Ось програма"));
    const olha = await clientOf("u-olha");
    const [d] = await dealsOf(olha);
    expect(d!.d.inquiryType).toBe("outbound");
    await unipile(ev("e2", "grp", false, "Коли виліт?"));
    const grp = await db.query.conversations.findFirst({ where: eq(schema.conversations.externalId, "grp") });
    expect(grp!.kind).toBe("group");
    expect(grp!.title).toBe("Ісландія березень");
    expect(await db.select().from(schema.deals)).toHaveLength(1);
  });

  it("реакції: значок під повідомленням, а на невідоме повідомлення - окремий рядок і угода", async () => {
    await ingest(igMessage({ user: "901", text: "Скільки коштує?", id: "mid-1", conv: "cr1", account: "ig-acc-1" }));
    const p = parseZernio({ id: "r1", event: "reaction.received", account: acc, conversation: { id: "cr1", participantId: "901" },
      reaction: { emoji: "❤️", action: "added", messageId: "mid-1", sender: { id: "901" } } });
    expect(p.events[0]!.kind).toBe("reaction");
    // Рахунок акаунта в helpers - ig-acc-1, як і тут
    await zernio({ id: "r1", event: "reaction.received", account: acc, conversation: { id: "cr1", participantId: "901" },
      reaction: { emoji: "❤️", action: "added", messageId: "mid-1", sender: { id: "901" } } });
    const m = await db.query.messages.findFirst({ where: eq(schema.messages.externalId, "mid-1") });
    expect((m!.meta as any).reactions.client).toBe("❤️");
    await zernio({ id: "r2", event: "reaction.received", account: acc, conversation: { id: "cr2", participantId: "902" },
      reaction: { emoji: "🔥", action: "added", messageId: "story-77", sender: { id: "902", username: "nina" } } });
    const nina = await clientOf("902");
    const line = await db.query.messages.findFirst({ where: eq(schema.messages.clientId, nina) });
    expect((line!.meta as any).type).toBe("reaction");
    expect(await dealsOf(nina)).toHaveLength(1);
  });

  it("v2 message.new розбирається, канали й службові події пропускаються", () => {
    const p = parseUnipile({ id: "evt", type: "message.new", account_id: "acc_1", account_provider: "TELEGRAM",
      payload: { id: "m1", chat_id: "c1", is_sender: false, sender_id: "u1", sender: { id: "u1", display_name: "Ян", public_identifier: "yan" }, text: "Привіт", timestamp: "2026-12-11T10:00:00Z",
        attachments: [{ id: "a1", type: "img", mimetype: "image/jpeg" }] } });
    const e = p.events[0] as any;
    expect(e.kind).toBe("message");
    expect(e.contact.username).toBe("yan");
    expect(e.message.attachments[0].url).toBe("unipile2://acc_1/c1/m1/a1");
    const svc = parseUnipile({ id: "evt2", type: "message.new", account_id: "acc_1", account_provider: "TELEGRAM", payload: { id: "m2", chat_id: "c1", is_event: true, event_type: 3, timestamp: "2026-12-11T10:00:00Z" } });
    expect(svc.events[0]!.kind).toBe("ignored");
  });
});

describe("рекламний кабінет і пересланий пост (записи 44, 56)", () => {
  it("номери пересланого поста дістаються з вкладення і посилання", () => {
    const r = shareRefs([{ type: "image", originalType: "ig_post", url: "https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=179001&signature=x",
      payload: { ig_post_media_id: "179002", permalink: "https://www.instagram.com/p/DAbc123xyz/" } }]);
    expect(r.shareIds).toEqual(expect.arrayContaining(["179001", "179002"]));
    expect(r.shortcodes).toEqual(["DAbc123xyz"]);
  });

  it("клієнт переслав рекламний пост - органіка стає рекламою з назвою оголошення", async () => {
    await setSecret("ZERNIO_API_KEY", "test-key", null);
    setRemote({
      zernioAds: async () => ({ more: false, items: [{
        platformAdId: "6001", name: "Грузія | відео", platform: "instagram", status: "active", campaignName: "Грузія зима", adSetName: "COLD | Грузія | UA",
        platformCampaignId: "c1", platformAdSetId: "s1", platformAdAccountId: "act_1",
        creative: { effectiveInstagramMediaId: "179002", instagramPermalinkUrl: "https://www.instagram.com/p/DAbc123xyz/", thumbnailUrl: "https://x/t.jpg" },
        metrics: { spend: 120.5, clicks: 300 },
      }] }),
    });
    expect(catalogRow({ name: "без ID" })).toBeNull();
    // Спочатку переписка прийшла до підключення кабінету - угода «Органіка»
    const ev = igMessage({ user: "andrew", username: "andrew_jack_11", text: null as unknown as string });
    ev.message.meta = { share: "post", shareIds: ["179002"] };
    await ingest(ev);
    await ingest(igMessage({ user: "andrew", text: "Можна дізнатися більше про цю пропозицію?" }));
    const clientId = await clientOf("andrew");
    let [d] = await dealsOf(clientId!);
    expect(d!.d.inquiryType).toBe("organic");
    // Кабінет підключено - каталог і звірка виправляють угоду
    expect(await syncAdCatalog()).toBe(1);
    expect(await matchSharedPosts()).toBe(1);
    [d] = await dealsOf(clientId!);
    expect(d!.d.inquiryType).toBe("ad_cold");
    expect(await dealTags(d!.d.id)).not.toContain("organic");
    const tp = await db.query.touchpoints.findFirst({ where: eq(schema.touchpoints.dealId, d!.d.id) });
    expect(tp!.adId).toBe("6001");
    // Новий клієнт пересилає той самий пост - одразу реклама
    const ev2 = igMessage({ user: "olena", text: null as unknown as string });
    ev2.message.meta = { share: "reel", shortcodes: ["DAbc123xyz"] };
    await ingest(ev2);
    const [d2] = await dealsOf((await clientOf("olena"))!);
    expect(d2!.d.inquiryType).toBe("ad_cold");
  });
});

describe("архів Instagram (запис 42)", () => {
  it("розмови архіву: відомий нік лягає в розмову Zernio без дублів, новий - окремий клієнт без угоди, групи окремо", async () => {
    const { createArchiveJob, runArchiveImport } = await import("../src/domain/igArchive");
    const at = new Date("2026-12-01T10:00:00Z");
    await ingest(igMessage({ user: "igsid-1", username: "andrew.jack_11", account: "ig-arch", text: "Привіт", at }));
    const account = await db.query.channelAccounts.findFirst({ where: eq(schema.channelAccounts.externalId, "ig-arch") });
    const owner = "Авторські тури";
    const job = await createArchiveJob(account!.id, { format: "ig-archive-v1", account: "ivantour.blog", owner, threads: [
      { box: "inbox", folder: "andrewjack_11_111", threadId: "111", username: "andrewjack_11", title: "Андрій", participants: ["Андрій", owner], messages: [
        { s: "Андрій", t: at.getTime() - 86400_000, c: "Давнє питання", l: "https://www.instagram.com/p/DAbc123xyz/" },
        { s: "Андрій", t: at.getTime(), c: "Привіт" },
        { s: owner, t: at.getTime() + 1000, c: null, m: ["photo"], r: [{ e: "❤", a: "Андрій" }] },
      ] },
      { box: "inbox", folder: "olena_222", threadId: "222", username: "olena", title: "Олена", participants: ["Олена", owner], messages: [
        { s: "Олена", t: Date.parse("2021-05-01T10:00:00Z"), c: "Скільки коштує Ісландія?" },
        { s: "Олена", t: Date.parse("2021-05-01T10:00:01Z"), c: null },
      ] },
      { box: "inbox", folder: "grp_333", threadId: "333", username: "grp", title: "Ісландія 2022", participants: ["А", "Б", owner], messages: [{ s: "А", t: at.getTime(), c: "Всім привіт" }] },
    ] }, "a.json.gz", null);
    expect(job.total).toBe(3);
    expect(await runArchiveImport(10)).toBe(3);
    await runArchiveImport(10);
    const j = await db.query.importJobs.findFirst();
    expect(j!.status).toBe("done");
    expect(j!.matched).toBe(1);
    const andrew = await clientOf("igsid-1");
    const msgs = await db.select().from(schema.messages).where(eq(schema.messages.clientId, andrew!));
    expect(msgs).toHaveLength(3); // «Привіт» з Zernio не задублювався
    expect(msgs.find((m) => m.text === "Давнє питання")!.meta).toMatchObject({ share: "post", archive: true });
    const olena = await clientOf("archive:222");
    expect(olena).toBeTruthy();
    expect(await dealsOf(olena!)).toHaveLength(0);
    const grp = await db.query.conversations.findFirst({ where: eq(schema.conversations.externalId, "archive:333") });
    expect(grp!.kind).toBe("group");
    expect(grp!.historySyncedAt).not.toBeNull();
  });
});
