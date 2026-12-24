import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "../src/db/client";
import { moveWebhooks, webhookState } from "../src/domain/webhookMove";
import { movedWebhookUrl } from "../src/lib/address";
import { getSecret, setSecret } from "../src/lib/settings";

const NEW = "https://crm.21way.com.ua", OLD = "https://test-crm.21way.com.ua";
type W = { id: string; url: string; secret?: string };

/** Посередники з наявними вебхуками; up - чи відповідає основна адреса */
function fake(o: { up?: boolean; unipile?: W[]; zernio?: W[]; zernioStatus?: number }) {
  const st = { up: o.up ?? true, unipile: o.unipile ?? [], zernio: o.zernio ?? [], puts: [] as any[], n: 0 };
  const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
  vi.stubGlobal("fetch", vi.fn(async (raw: string | URL, init: RequestInit = {}) => {
    const u = new URL(String(raw)), m = init.method ?? "GET";
    if (u.pathname === "/api/health") return st.up ? json({ ok: true }) : json({}, 502);
    if (u.pathname.endsWith("/v1/webhooks/settings")) {
      if (o.zernioStatus) return json({ error: "no access" }, o.zernioStatus);
      const view = (w: W) => ({ _id: w.id, url: w.url, secret: "zernio-side", isActive: true, failureCount: 0 });
      if (m === "GET") return json({ webhooks: st.zernio.map(view) });
      const b = JSON.parse(String(init.body)); st.puts.push(b);
      const w = st.zernio.find((x) => x.id === b.webhookId)!; w.url = b.url;
      return json({ success: true, webhook: view(w) });
    }
    const hook = u.pathname.match(/\/webhooks\/endpoints\/([^/]*)$/);
    if (hook && m === "GET") return json({ data: st.unipile });
    if (hook && m === "DELETE") { st.unipile = st.unipile.filter((w) => w.id !== hook[1]); return json({}); }
    if (hook && m === "POST") {
      const w = { id: `new${++st.n}`, url: JSON.parse(String(init.body)).url, secret: `secret-of-new-webhook-${st.n}` };
      st.unipile.push(w); return json(w);
    }
    throw new Error(`Несподіваний запит ${m} ${u}`);
  }));
  return st;
}

describe("Основна адреса CRM (запис 148)", () => {
  const was = process.env.APP_URL;
  beforeEach(async () => {
    process.env.APP_URL = NEW;
    await setSecret("UNIPILE_API_KEY", "unipile-key", null);
    await setSecret("UNIPILE_WEBHOOK_SECRET", "secret-of-old-webhook", null);
    await setSecret("ZERNIO_API_KEY", "zernio-key", null);
    await setSecret("ZERNIO_WEBHOOK_SECRET", "zernio-secret-long-enough", null);
  });
  afterEach(() => { vi.unstubAllGlobals(); if (was === undefined) delete process.env.APP_URL; else process.env.APP_URL = was; });

  it("переносить лише вебхуки CRM з колишньої адреси", () => {
    const p = "/api/webhooks/zernio";
    expect(movedWebhookUrl(`${OLD}${p}`, p, NEW)).toBe(`${NEW}${p}`);
    expect(movedWebhookUrl(`${NEW}${p}`, p, NEW)).toBeNull();
    expect(movedWebhookUrl(`https://hooks.example.com${p}`, p, NEW)).toBeNull();
    expect(movedWebhookUrl(`${OLD}/api/webhooks/tilda`, p, NEW)).toBeNull();
    expect(movedWebhookUrl(`${OLD}${p}`, p, OLD)).toBeNull();
    expect(movedWebhookUrl("не адреса", p, NEW)).toBeNull();
  });

  it("Unipile: спершу новий вебхук, старий прибирається наступним проходом, далі нічого не змінюється", async () => {
    const st = fake({ unipile: [{ id: "old", url: `${OLD}/api/webhooks/unipile` }, { id: "чужий", url: "https://hooks.example.com/api/webhooks/unipile" }] });
    await moveWebhooks();
    expect(st.unipile.map((w) => w.id)).toEqual(["old", "чужий", "new1"]);
    expect(await getSecret("UNIPILE_WEBHOOK_SECRET")).toBe("secret-of-new-webhook-1");
    expect((await webhookState(db)).unipileOld).toBe(1);
    await moveWebhooks();
    expect(st.unipile.map((w) => w.id)).toEqual(["чужий", "new1"]);
    expect(await moveWebhooks()).toBe(0);
    expect(st.unipile.map((w) => w.id)).toEqual(["чужий", "new1"]);
    expect(await getSecret("UNIPILE_WEBHOOK_SECRET")).toBe("secret-of-new-webhook-1");
  });

  it("Zernio: змінюється лише адреса, секрет той самий; у стані секретів немає", async () => {
    const st = fake({ zernio: [{ id: "z1", url: `${OLD}/api/webhooks/zernio` }, { id: "z2", url: "https://hooks.example.com/api/webhooks/other" }] });
    await moveWebhooks();
    expect(st.puts).toEqual([{ webhookId: "z1", url: `${NEW}/api/webhooks/zernio`, secret: "zernio-secret-long-enough" }]);
    await moveWebhooks();
    expect(st.puts).toHaveLength(1);
    const s = await webhookState(db);
    expect(s.zernio).toEqual([{ url: `${NEW}/api/webhooks/zernio`, active: true, failures: 0, lastFiredAt: null }]);
    expect(JSON.stringify(s)).not.toMatch(/secret|zernio-side/);
  });

  it("якщо основна адреса не відповідає - нічого не чіпаємо", async () => {
    const st = fake({ up: false, unipile: [{ id: "old", url: `${OLD}/api/webhooks/unipile` }], zernio: [{ id: "z1", url: `${OLD}/api/webhooks/zernio` }] });
    expect(await moveWebhooks()).toBe(0);
    expect(st.unipile).toHaveLength(1);
    expect(st.puts).toHaveLength(0);
    expect(await getSecret("UNIPILE_WEBHOOK_SECRET")).toBe("secret-of-old-webhook");
    expect((await webhookState(db)).error).toContain("не відповідає");
  });

  it("помилка Zernio не заважає Telegram і видна у стані", async () => {
    const st = fake({ zernioStatus: 403, unipile: [{ id: "old", url: `${OLD}/api/webhooks/unipile` }] });
    await moveWebhooks();
    expect(st.unipile).toHaveLength(2);
    expect((await webhookState(db)).error).toContain("Zernio 403");
  });
});
