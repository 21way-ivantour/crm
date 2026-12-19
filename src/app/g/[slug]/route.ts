import type { NextRequest } from "next/server";
import { db } from "../../../db/client";
import { guideBySlug, logGuideOpen } from "../../../domain/guides";
import { storage } from "../../../lib/storage";

/** Публічне посилання на гайд (без входу в CRM): PDF відкривається в браузері; відкриття записується (?u=<нік Instagram>) */
export async function GET(req: NextRequest, ctx: { params: Promise<{ slug: string }> }) {
  const g = await guideBySlug(db, (await ctx.params).slug);
  if (!g?.storageKey) return new Response("Гайд не знайдено", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const u = req.nextUrl.searchParams.get("u");
  await logGuideOpen(db, g.id, u && !u.includes("{{") ? u : null, { ua: req.headers.get("user-agent")?.slice(0, 200) ?? null }).catch((e) => console.error("guide open", e));
  const data = await storage().get(g.storageKey);
  const name = encodeURIComponent(g.fileName ?? `${g.slug}.pdf`);
  return new Response(new Uint8Array(data), {
    headers: { "Content-Type": g.mime ?? "application/pdf", "Content-Disposition": `inline; filename*=UTF-8''${name}`, "Cache-Control": "private, max-age=60" },
  });
}
