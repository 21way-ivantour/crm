import { NextResponse, type NextRequest } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { db } from "../../../../db/client";
import { mcpHandle } from "../../../../domain/mcp";
import { getSecret } from "../../../../lib/settings";

/**
 * Коннектор CRM для Claude (запис 117): адреса <CRM>/api/mcp/<ключ> додається в claude.ai як власний коннектор.
 * Лише читання. Ключ - MCP_TOKEN з «Інтеграцій»; нова генерація ключа відключає старий коннектор.
 */
async function authorized(token: string) {
  const secret = await getSecret("MCP_TOKEN");
  return !!secret && secret.length >= 16 && token.length === secret.length && timingSafeEqual(Buffer.from(token), Buffer.from(secret));
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ token: string }> }) {
  if (!(await authorized((await ctx.params).token))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = await req.json().catch(() => null);
  if (!body) return NextResponse.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400 });
  const batch = Array.isArray(body) ? body : [body];
  const out = (await Promise.all(batch.map((m) => mcpHandle(db, m)))).filter(Boolean);
  if (!out.length) return new Response(null, { status: 202 });
  return NextResponse.json(Array.isArray(body) ? out : out[0]);
}

/** Потоку з сервера немає - лише запити POST */
export async function GET() {
  return new Response(null, { status: 405, headers: { Allow: "POST" } });
}

export async function DELETE() {
  return new Response(null, { status: 204 });
}
