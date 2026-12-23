import { describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { db, schema } from "../src/db/client";
import { ingest } from "../src/domain/ingest";
import { dedupeConversations } from "../src/domain/dedupe";
import { clientFeed } from "../src/domain/workspace";
import { updateDeal } from "../src/domain/deals";
import { addReview, deleteReview, listReviews, reviewFile } from "../src/domain/reviews";
import { runKommoNameMatch } from "../src/domain/kommo";
import { createClient } from "../src/domain/clients";
import { SYSTEM } from "../src/domain/audit";
import { LocalStorage, setStorage } from "../src/lib/storage";
import { dealsOf, igMessage } from "./helpers";

const admin = { id: "00000000-0000-0000-0000-000000000000", permissions: { scope: "all", pipelines: "*", channels: "*", sensitive: {}, sections: {} } } as never;

describe("записи 90-96", () => {
  it("те саме повідомлення з вебхука і з історії під ID різного виду не задвоюється; справжній повтор лишається", async () => {
    const t = new Date(Date.now() - 60_000);
    const a = await ingest(igMessage({ user: "tw", text: "Добрий день" }));
    // Вебхук з телефону: внутрішній ID Zernio
    expect((await ingest(igMessage({ user: "tw", out: true, text: "Ось програма  туру ", id: "65a1b2c3d4e5f60718293a4b", at: t }))).status).not.toBe("duplicate");
    // Список чатів / історія: ID Instagram, час на 40 с інший
    const h = igMessage({ user: "tw", out: true, text: "Ось програма туру", id: "aWdfZAGlkX3RocmVhZDoxNzg0MTQwMDAwMDAwMDAwMDAwMDAw", at: new Date(t.getTime() + 40_000) });
    expect((await ingest(h)).status).toBe("duplicate");
    // Клієнт двічі надіслав «+» з того самого джерела - обидва зберігаються
    await ingest(igMessage({ user: "tw", text: "+", id: "65a1b2c3d4e5f60718293a01" }));
    expect((await ingest(igMessage({ user: "tw", text: "+", id: "65a1b2c3d4e5f60718293a02" }))).status).not.toBe("duplicate");
    const feed = await clientFeed(db, admin, a.clientId!, null);
    expect(feed.messages.filter((m) => m.text?.trim().startsWith("Ось програма"))).toHaveLength(1);
    expect(feed.messages.filter((m) => m.text === "+")).toHaveLength(2);
  });

  it("старі дублі з двох шляхів посередника ховаються при прибиранні", async () => {
    const a = await ingest(igMessage({ user: "tw2", text: "Привіт" }));
    const conv = (await db.select().from(schema.conversations).where(eq(schema.conversations.clientId, a.clientId!)))[0]!;
    const now = new Date();
    await db.insert(schema.messages).values({ conversationId: conv.id, clientId: a.clientId, externalId: "65a1b2c3d4e5f60718293aff", direction: "out", senderType: "native_app", text: "Ціна 2990 €", sentAt: now, source: "zernio" });
    await db.insert(schema.messages).values({ conversationId: conv.id, clientId: a.clientId, externalId: "aWdfZAGlkX3RocmVhZDoxNzg0MTQwMDAwMDAwMDAwMDAwMDAx", direction: "out", senderType: "native_app", text: "Ціна 2990 €", sentAt: new Date(now.getTime() + 30_000), source: "zernio" });
    const d = await dedupeConversations(db, { messages: true });
    expect(d.messages).toBeGreaterThanOrEqual(1);
    const feed = await clientFeed(db, admin, a.clientId!, null);
    expect(feed.messages.filter((m) => m.text === "Ціна 2990 €")).toHaveLength(1);
  });

  it("групові чати більше не зберігаються", async () => {
    const ev = igMessage({ user: "g1", text: "Всім привіт", provider: "unipile", platform: "telegram", account: "tg-1" });
    ev.conversationKind = "group";
    expect((await ingest(ev)).status).toBe("ignored");
    expect(await db.select().from(schema.conversations).where(eq(schema.conversations.kind, "group"))).toHaveLength(0);
  });

  it("причина відмови редагується в угоді", async () => {
    const r = await ingest(igMessage({ user: "lr", text: "Скільки коштує?" }));
    const [d] = await dealsOf(r.clientId!);
    const u = await updateDeal(db, SYSTEM, d!.d.id, { lostReason: "Висока ціна" }, { lostReason: null });
    expect(u.lostReason).toBe("Висока ціна");
  });

  it("шлях клієнта: підписка, потім написав сам - окремий крок без ручних міток", async () => {
    const at = new Date(Date.now() - 3600_000);
    const s = await ingest({ kind: "subscription", provider: "zernio", platform: "instagram", accountExternalId: "ig-1",
      contact: { externalUserId: "chatplace:901", username: "marta" }, at, trigger: "ЯПОНІЯ" });
    await ingest(igMessage({ user: "igsid-marta", username: "marta", text: "Розкажіть про тур" }));
    const tps = await db.select().from(schema.touchpoints).where(eq(schema.touchpoints.clientId, s.clientId!));
    expect(tps.map((t) => t.inquiryType).sort()).toEqual(["organic", "subscription"]);
    expect(new Set(tps.map((t) => t.dealId)).size).toBe(1);
  });

  it("відгук: текст і скриншоти зберігаються, видаляються з картки", async () => {
    setStorage(new LocalStorage(mkdtempSync(path.join(tmpdir(), "rev-"))));
    const r = await ingest(igMessage({ user: "rv", text: "Дякую за тур!" }));
    const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
    const rev = await addReview(db, SYSTEM, r.clientId!, { text: "Все було чудово", dealId: null, files: [{ data: png, name: "s.png", type: "image/png" }] });
    await expect(addReview(db, SYSTEM, r.clientId!, { text: null, dealId: null, files: [{ data: png, name: "a.pdf", type: "application/pdf" }] })).rejects.toThrow(/не картинка/);
    const list = await listReviews(db, r.clientId!);
    expect(list).toHaveLength(1);
    expect(list[0]!.files).toHaveLength(1);
    const f = await reviewFile(db, list[0]!.files[0]!.id, async () => {});
    expect(f.data.equals(png)).toBe(true);
    await deleteReview(db, SYSTEM, rev.id);
    expect(await listReviews(db, r.clientId!)).toHaveLength(0);
  });

  it("клієнт з Kommo без переписки отримує підказку обʼєднати з тезкою, що має переписку", async () => {
    const m = await ingest(igMessage({ user: "kn", name: "Оксана Коваль", text: "Добрий день" }));
    const k = await createClient(db, SYSTEM, { displayName: "Оксана  Коваль", origin: "import" });
    await db.update(schema.clients).set({ customFields: { kommoContactId: "555" } }).where(eq(schema.clients.id, k.id));
    expect(await runKommoNameMatch()).toBe(1);
    const s = await db.select().from(schema.duplicateSuggestions);
    expect(s.some((x) => [x.clientA, x.clientB].sort().join() === [k.id, m.clientId!].sort().join())).toBe(true);
    // Повторно не перевіряє
    expect(await runKommoNameMatch()).toBe(0);
    const c = await db.query.clients.findFirst({ where: and(eq(schema.clients.id, k.id), sql`custom_fields->>'kommoNameChecked' = '1'`) });
    expect(c).toBeTruthy();
  });
});
