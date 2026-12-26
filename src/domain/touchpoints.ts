/**
 * Джерело звернення (дотик): реклама (холодна / ретаргет / схожа аудиторія), підписка, органіка, повторне, сайт.
 * Аудиторію, гео й напрямок беремо з довідника реклами, а якщо його немає - розбираємо з назв
 * кампанії/групи за домовленістю про назви: «RT | Мадейра | UA», «COLD_Ісландія_PL».
 */
import { eq } from "drizzle-orm";
import { schema, type Executor } from "../db/client";
import { mainAd } from "./adTwins";

export type Audience = "cold" | "retarget" | "lookalike" | "other";
export type InquiryType = (typeof schema.inquiryTypeEnum.enumValues)[number];

export type Referral = {
  adId?: string | null; adTitle?: string | null; source?: string | null; ref?: string | null; ctwaClid?: string | null;
  campaignId?: string | null; campaignName?: string | null; adsetId?: string | null; adsetName?: string | null; adName?: string | null;
  utmSource?: string | null; utmMedium?: string | null; utmCampaign?: string | null; utmContent?: string | null; utmTerm?: string | null;
  raw?: unknown;
};

const AUDIENCE_TOKENS: [RegExp, Audience][] = [
  [/^(rt|ret|rtg|retarget|retargeting|ретарг\p{L}*|рт)$/iu, "retarget"],
  [/^(lal|lla|lookalike|схож\p{L}*|look-alike)$/iu, "lookalike"],
  [/^(cold|холод\p{L}*|broad|широк\p{L}*|int|interests|інтереси)$/iu, "cold"],
];
/** Ціль кампанії в назві («16.12 Японія сакури / DM»). Ретаргет у таких назвах підписаний, тож без підпису - холодна аудиторія */
const GOAL_TOKEN = /^(dm|трафік|трафик|traffic|лід|ліди|leads?)$/iu;
const GEO_WORDS: [RegExp, string][] = [[/^(україна|украина|ukraine)$/iu, "UA"], [/^(європа|европа|europe)$/iu, "EU"]];

/** Скорочення в назвах кампаній: НР - Новий Рік, НЗ і «Н. Зеландія» - Нова Зеландія */
function expandAdName(name: string) {
  return name.replace(/(^|[^\p{L}])нр(?=$|[^\p{L}])/giu, "$1Новий Рік").replace(/(^|[^\p{L}])(?:нз(?=$|[^\p{L}])|н\.\s*зеланд\p{L}*)/giu, "$1Нова Зеландія");
}

/** Напрямок за назвою реклами; «ПАР НР» → «Південна Африка Новий Рік», якщо такий напрямок є */
function adDirection(name: string, directions: { id: string; name: string; aliases: string[] }[]) {
  const text = expandAdName(name);
  const id = matchDirection(text, directions);
  if (!id || !/новий рік/iu.test(text)) return id;
  const base = directions.find((d) => d.id === id)!.name;
  return directions.find((d) => d.name.toLowerCase() === `${base} новий рік`.toLowerCase())?.id ?? id;
}

export function tokenize(name: string | null | undefined): string[] {
  if (!name) return [];
  return name.split(/\s*[|_/\\]\s*|\s+-\s+|\s*·\s*/).map((t) => t.trim()).filter(Boolean);
}

/** Розбір назв реклами. Пріоритет: група оголошень, потім кампанія, потім назва оголошення. */
export function parseAdNames(names: (string | null | undefined)[], directions: { id: string; name: string; aliases: string[] }[]) {
  let audience: Audience | null = null;
  let geo: string | null = null;
  let directionId: string | null = null;
  for (const n of names) {
    const tokens = tokenize(n);
    const words = tokens.flatMap((t) => t.split(/[\s,;:+()\[\]]+/)).filter(Boolean);
    for (const t of [...tokens, ...words]) {
      if (audience) break;
      for (const [re, a] of AUDIENCE_TOKENS) if (re.test(t)) { audience = a; break; }
    }
    if (!geo) {
      const last = [...tokens].reverse().find((t) => /^[A-Za-z]{2}$/.test(t) && !GOAL_TOKEN.test(t) && !AUDIENCE_TOKENS.some(([re]) => re.test(t)));
      geo = last?.toUpperCase() ?? GEO_WORDS.find(([re]) => words.some((w) => re.test(w)))?.[1] ?? null;
    }
    if (!directionId && n) directionId = adDirection(n, directions);
  }
  if (!audience && names.some((n) => tokenize(n).some((t) => GOAL_TOKEN.test(t)))) audience = "cold";
  return { audience, geo, directionId };
}

/** Найдовший збіг аліасу виграє: «Ісландія (Кити)» сильніше за «Ісландія» */
export function matchDirection(text: string, directions: { id: string; name: string; aliases: string[] }[]): string | null {
  const low = ` ${text.toLowerCase()} `;
  let best: { id: string; len: number } | null = null;
  for (const d of directions) {
    for (const a of [d.name, ...d.aliases]) {
      const al = a.toLowerCase();
      if (al.length < 2) continue;
      // Відмінки: «Ісландію», «Мадейру», «на Азорах» - обрізаємо кінцеву голосну і дозволяємо закінчення
      const stem = al.length >= 5 ? al.replace(/[аяіиоуєюйьыe]$/u, "") : al;
      const tail = stem === al && al.length < 5 ? "" : "\\p{L}{0,3}";
      const re = new RegExp(`(^|[^\\p{L}])${stem.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}${tail}($|[^\\p{L}])`, "u");
      if (re.test(low) && (!best || al.length > best.len)) best = { id: d.id, len: al.length };
    }
  }
  return best?.id ?? null;
}

export function audienceToType(a: Audience | null): InquiryType {
  return a === "cold" ? "ad_cold" : a === "retarget" ? "ad_retarget" : a === "lookalike" ? "ad_lookalike" : "ad_other";
}

export function isAdReferral(r: Referral | null | undefined): boolean {
  if (!r) return false;
  return Boolean(r.adId || r.ctwaClid || r.campaignId || (r.source && /(^|[^a-z])ads?([^a-z]|$)/i.test(r.source)) || (r.utmMedium && /cpc|paid|ads?$/i.test(r.utmMedium)));
}

let directionCache: { at: number; list: { id: string; name: string; aliases: string[] }[] } | null = null;
export async function loadDirections(ex: Executor) {
  if (directionCache && Date.now() - directionCache.at < 60_000) return directionCache.list;
  const list = (await ex.select().from(schema.directions)).map((d) => ({ id: d.id, name: d.name, aliases: d.aliases ?? [] }));
  directionCache = { at: Date.now(), list };
  return list;
}
export function clearDirectionCache() { directionCache = null; }

/** Класифікація рекламного дотику з урахуванням довідника реклами */
export async function classifyAd(ex: Executor, ref: Referral) {
  const r = await mainAd(ex, ref);
  const directions = await loadDirections(ex);
  const cat = r.adId ? await ex.query.adCatalog.findFirst({ where: eq(schema.adCatalog.adId, r.adId) }) : undefined;
  const campaignName = r.campaignName ?? cat?.campaignName ?? r.utmCampaign ?? null;
  const adsetName = r.adsetName ?? cat?.adsetName ?? null;
  const adName = r.adName ?? cat?.adName ?? r.adTitle ?? null;
  const parsed = parseAdNames([adsetName, campaignName, adName, r.utmContent], directions);
  // Заготовлений текст реклами (записи 83-84): аудиторія й напрямок уже визначені за таблицею кампаній
  const cta = (r.raw as { cta?: { audience: Audience; directionId: string | null } } | null)?.cta;
  if (cta) { parsed.audience = cta.audience; parsed.directionId = cta.directionId ?? parsed.directionId; }
  const audience = (cat?.audience as Audience | null) ?? parsed.audience;
  return {
    inquiryType: audienceToType(audience),
    audience: audience ?? "other" as Audience,
    geo: cat?.geo ?? parsed.geo,
    directionId: cat?.directionId ?? parsed.directionId,
    campaignId: r.campaignId ?? cat?.campaignId ?? null, campaignName,
    adsetId: r.adsetId ?? cat?.adsetId ?? null, adsetName,
  };
}

export async function recordTouchpoint(ex: Executor, input: {
  clientId: string; dealId?: string | null; occurredAt: Date; channelAccountId?: string | null;
  inquiryType: InquiryType; referral?: Referral | null; audience?: Audience | null; geo?: string | null; directionId?: string | null;
  campaignId?: string | null; campaignName?: string | null; adsetId?: string | null; adsetName?: string | null;
}) {
  const r: Referral = input.referral ? await mainAd(ex, input.referral, input.occurredAt) : {};
  const [t] = await ex.insert(schema.touchpoints).values({
    clientId: input.clientId, dealId: input.dealId ?? null, occurredAt: input.occurredAt,
    channelAccountId: input.channelAccountId ?? null, inquiryType: input.inquiryType,
    audience: input.audience ?? null, geo: input.geo ?? null, directionId: input.directionId ?? null,
    adId: r.adId ?? null, adTitle: r.adTitle ?? null, adSource: r.source ?? null, ref: r.ref ?? null, ctwaClid: r.ctwaClid ?? null,
    campaignId: input.campaignId ?? r.campaignId ?? null, campaignName: input.campaignName ?? r.campaignName ?? null,
    adsetId: input.adsetId ?? r.adsetId ?? null, adsetName: input.adsetName ?? r.adsetName ?? null,
    utmSource: r.utmSource ?? null, utmMedium: r.utmMedium ?? null, utmCampaign: r.utmCampaign ?? null,
    utmContent: r.utmContent ?? null, utmTerm: r.utmTerm ?? null, raw: (r.raw as object) ?? null,
  }).returning();
  return t!;
}

/** Системна мітка за типом звернення */
export function tagForInquiry(t: InquiryType): string | null {
  switch (t) {
    case "ad_cold": return "cold";
    case "ad_retarget": return "retarget";
    case "ad_lookalike": return "lookalike";
    case "repeat": return "repeat";
    case "subscription": return "subscription";
    case "organic": return "organic";
    case "site": return "site";
    case "comment": return "comment";
    case "outbound": return "outbound";
    case "threads": return "threads";
    default: return null;
  }
}
