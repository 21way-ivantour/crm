import { NextResponse, type NextRequest } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { db } from "../../../../db/client";
import { handleGuideRequest } from "../../../../domain/guides";
import { getSecret } from "../../../../lib/settings";

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * ManyChat «Зовнішній запит» після надсилання гайду (записи 108, 113):
 * POST ?secret=… {"guide":"<адреса або країна>","contact_id":"{{contact_id}}","username":"{{ig_username}}","name":"{{full_name}}"}
 * Відповідь: посилання на гайд для кнопки, якщо ManyChat захоче взяти його з відповіді.
 */
export async function POST(req: NextRequest) {
  const secret = await getSecret("MANYCHAT_WEBHOOK_SECRET");
  const given = req.nextUrl.searchParams.get("secret") ?? req.headers.get("x-crm-secret") ?? (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!secret || !given || !same(secret, given)) return NextResponse.json({ error: "bad secret" }, { status: 401 });
  const b = await req.json().catch(() => null) as Record<string, unknown> | null;
  if (!b) return NextResponse.json({ error: "bad body" }, { status: 400 });
  const s = (k: string) => { const v = b[k]; return v == null || String(v).includes("{{") ? null : String(v).trim() || null; };
  const guide = s("guide") ?? s("country") ?? s("tag");
  if (!guide) return NextResponse.json({ error: "guide is required" }, { status: 400 });
  try {
    const r = await db.transaction((tx) => handleGuideRequest(tx, {
      guide, contactId: s("contact_id") ?? s("subscriber_id") ?? s("id"), username: s("username") ?? s("ig_username") ?? s("instagram_username"),
      name: s("name") ?? s("full_name"), raw: b,
    }));
    const base = (process.env.APP_URL || req.nextUrl.origin).replace(/\/$/, "");
    return NextResponse.json({ ok: true, url: `${base}/g/${r.guide}`, client_id: r.clientId, deal_id: r.dealId });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 404 });
  }
}
