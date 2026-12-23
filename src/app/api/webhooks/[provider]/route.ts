/**
 * Приймач вебхуків: /api/webhooks/zernio | unipile | chatplace | tilda
 * 1) перевірка підпису/секрету; 2) збереження події як є; 3) спроба обробити одразу.
 * Посереднику завжди відповідаємо 200 швидко, якщо подію збережено - інакше він повторюватиме.
 */
import { NextResponse, type NextRequest } from "next/server";
import { verifyZernio } from "../../../../connectors/zernio";
import { verifyUnipile } from "../../../../connectors/unipile";
import { verifyChatplace } from "../../../../connectors/chatplace";
import { verifyTilda } from "../../../../connectors/tilda";
import { parsePayload } from "../../../../connectors";
import type { Provider } from "../../../../connectors/types";
import { processEvent, storeEvent } from "../../../../domain/events";
import { readLimited, type Ctx } from "../../../../server/http";
import { getSecret } from "../../../../lib/settings";

const PROVIDERS = new Set(["zernio", "unipile", "chatplace", "tilda"]);
/** Події месенджерів - це кілька кілобайтів тексту; файли приходять посиланнями */
const MAX_BODY = 5 * 1024 * 1024;

export async function POST(req: NextRequest, ctx: Ctx<{ provider: string }>) {
  const { provider } = await ctx.params;
  if (!PROVIDERS.has(provider)) return NextResponse.json({ error: "unknown provider" }, { status: 404 });
  const raw = await readLimited(req, MAX_BODY);
  if (raw === null) return NextResponse.json({ error: "too large" }, { status: 413 });
  const url = new URL(req.url);
  const ok = provider === "zernio" ? verifyZernio(raw, req.headers, await getSecret("ZERNIO_WEBHOOK_SECRET"))
    : provider === "unipile" ? verifyUnipile(raw, req.headers, url, await getSecret("UNIPILE_WEBHOOK_SECRET"))
    : provider === "chatplace" ? verifyChatplace(req.headers, url, await getSecret("CHATPLACE_WEBHOOK_SECRET"))
    : verifyTilda(req.headers, url, await getSecret("TILDA_WEBHOOK_SECRET"));
  if (!ok) return NextResponse.json({ error: "bad signature" }, { status: 401 });

  let payload: unknown;
  const ctype = req.headers.get("content-type") ?? "";
  try {
    payload = ctype.includes("application/x-www-form-urlencoded") ? Object.fromEntries(new URLSearchParams(raw)) : JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "bad body" }, { status: 400 });
  }
  if (provider === "tilda" && typeof payload === "object" && payload) {
    // Секрет у параметрах не зберігаємо
    delete (payload as Record<string, unknown>).secret;
  }
  const parsed = parsePayload(provider as Provider, payload);
  if (parsed.events.every((e) => e.kind === "ignored") && parsed.eventType === "test") return NextResponse.json({ ok: true });
  const id = await storeEvent(provider as Provider, parsed.externalEventId, parsed.eventType, payload);
  if (id !== null) {
    try { await processEvent(id); } catch (e) { console.error("webhook processing deferred", e); }
  }
  return NextResponse.json({ ok: true });
}
