import { describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import { ingest } from "../src/domain/ingest";
import { createGuide, guideSlugsIn, guideStats, listGuides, normalizeKeyword, updateGuide } from "../src/domain/guides";
import { parseZernio } from "../src/connectors/zernio";
import { igMessage } from "./helpers";

const file = { storageKey: "g.pdf", mime: "application/pdf", fileName: "g.pdf", sizeBytes: 10 };
const tagsOf = async (clientId: string) =>
  (await db.execute(sql`select t.name from client_tags ct join tags t on t.id = ct.tag_id where ct.client_id = ${clientId}`) as unknown as { name: string }[]).map((t) => t.name);

describe("запис 127: гайди без зовнішнього запиту ManyChat", () => {
  it("кодове слово від людини → «запросили», мітка і напрямок угоди; посилання в нашому повідомленні → «надіслано»; без повторів", async () => {
    const dirs = await db.select().from(schema.directions);
    const dir = dirs.find((d) => /груз/i.test(d.name)) ?? dirs[0]!;
    const g = await createGuide(db, { country: "Грузія", title: "Що привезти", directionId: dir.id, keywords: "Грузія, georgia", file });
    expect(g.slug).toBe("hruziia");
    expect(g.keywords).toEqual(["грузія", "georgia"]);
    // Другий гайд тієї ж країни - інша адреса, той самий кодове слово заборонено
    await expect(createGuide(db, { country: "Грузія", title: "Лижі", keywords: "ГРУЗІЯ", file })).rejects.toThrow(/вже є/);
    const g2 = await createGuide(db, { country: "Грузія", title: "Лижі", keywords: "лижі", file });
    expect(g2.slug).not.toBe("hruziia");

    const r = await ingest(igMessage({ user: "ig-anna", username: "anna", text: "Грузія 🔥", id: "kw-1" }));
    expect(await tagsOf(r.clientId!)).toContain("Гайд: Грузія · Що привезти");
    const deal = (await db.query.deals.findFirst({ where: eq(schema.deals.clientId, r.clientId!) }))!;
    expect(deal.directionId).toBe(dir.id);
    // ManyChat відповів кнопкою з посиланням (у тексті немає - тільки в даних повідомлення)
    const out = igMessage({ user: "ig-anna", username: "anna", text: "Тримайте гайд", out: true, id: "kw-2" });
    out.message.meta = { links: ["https://test-crm.21way.com.ua/g/hruziia?u=anna"] };
    await ingest(out);
    // Повтор того самого слова - не рахується вдруге
    await ingest(igMessage({ user: "ig-anna", username: "anna", text: "грузія", id: "kw-3" }));
    // Звичайне повідомлення з назвою країни в довгому реченні - не запит
    await ingest(igMessage({ user: "ig-bob", text: "Скажіть, а в Грузію в березні є тур і скільки коштує переліт?", id: "kw-4" }));
    const [row] = (await listGuides(db)).filter((x) => x.id === g.id);
    expect(row!.requested).toBe(1);
    expect(row!.sent).toBe(1);
    const st = (await guideStats(db, { from: new Date(Date.now() - 86400_000), to: new Date(Date.now() + 60_000) })).find((x) => x.id === g.id)!;
    expect(st.requested).toBe(1);
    expect(st.people).toBe(1);
    expect(st.deals).toBe(1);
    expect(st.bookings).toBe(0);
    // Зміна кодових слів
    const { guide } = await updateGuide(db, g.id, { keywords: "georgia, Гудаурі" });
    expect(guide.keywords).toEqual(["georgia", "гудаурі"]);
  });

  it("розбір: адреси гайдів у тексті й кнопках; посилання з кнопки Zernio потрапляє в meta.links", () => {
    expect(normalizeKeyword("  Гайд: ГРУЗІЯ!!! 🇬🇪 ")).toBe("гайд грузія");
    expect(guideSlugsIn("Ось гайд https://crm.x/g/islandiia?u=x", { links: ["https://crm.x/g/hruziia-lyzhi"] })).toEqual(["islandiia", "hruziia-lyzhi"]);
    const parsed = parseZernio({
      event: "message.sent", id: "evt-1",
      message: { id: "mid-1", conversationId: "c-1", accountId: "acc-1", platform: "instagram", text: "Тримайте гайд", sentVia: "workflow",
        attachments: [{ type: "template", payload: { buttons: [{ type: "web_url", url: "https://test-crm.21way.com.ua/g/hruziia", title: "Завантажити гайд" }] } }] },
      conversation: { id: "c-1", participantId: "u-1", participantUsername: "anna" },
      account: { id: "acc-1", platform: "instagram" },
    } as never);
    const ev = parsed.events.find((e) => e.kind === "message") as { message: { meta: { links?: string[] } } } | undefined;
    expect(ev?.message.meta.links).toEqual(["https://test-crm.21way.com.ua/g/hruziia"]);
  });
});
