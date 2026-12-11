/**
 * Мінімальне читання .xlsx: значення клітинок як їх зберегла таблиця (для формул - готовий результат).
 * exceljs губить результати формул-масивів із Google Таблиць, тому читаємо XML напряму.
 */
import JSZip from "jszip";

export type Cell = string | number | boolean | null;
export type Sheets = Record<string, Record<string, Cell>[]>;

const unescape = (s: string) => s
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

/** Текст з <si>/<is>: усі <t> підряд (rich text теж) */
const textOf = (xml: string) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => unescape(m[1]!)).join("");

const colIndex = (letters: string) => [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);

export function parseSheetXml(xml: string, shared: string[]): Cell[][] {
  const rows: Cell[][] = [];
  for (const rm of xml.matchAll(/<row\b[^>]*?\br="(\d+)"[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const r = Number(rm[1]) - 1;
    const row: Cell[] = [];
    for (const cm of (rm[2] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1]!;
      const ref = attrs.match(/\br="([A-Z]+)\d+"/);
      if (!ref) continue;
      const t = attrs.match(/\bt="(\w+)"/)?.[1];
      const inner = cm[2] ?? "";
      const v = inner.match(/<v>([\s\S]*?)<\/v>/)?.[1];
      let val: Cell = null;
      if (t === "s") val = v != null ? shared[Number(v)] ?? null : null;
      else if (t === "inlineStr") val = textOf(inner);
      else if (t === "b") val = v === "1";
      else if (t === "str" || t === "e") val = v != null ? unescape(v) : null;
      else if (v != null && v !== "") val = Number(v);
      if (typeof val === "string") val = val.trim() === "" ? null : val;
      row[colIndex(ref[1]!) - 1] = val;
    }
    rows[r] = row;
  }
  return rows;
}

export async function readXlsx(buf: Buffer): Promise<Sheets> {
  const zip = await JSZip.loadAsync(buf);
  const read = async (p: string) => (await zip.file(p)?.async("string")) ?? "";
  const sstXml = await read("xl/sharedStrings.xml");
  const shared = [...sstXml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1]!));
  const wbXml = await read("xl/workbook.xml");
  const rels = await read("xl/_rels/workbook.xml.rels");
  const target = new Map([...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => [m[0].match(/\bId="([^"]+)"/)?.[1], m[0].match(/\bTarget="([^"]+)"/)?.[1]]));
  const out: Sheets = {};
  for (const sm of wbXml.matchAll(/<sheet\b[^>]*>/g)) {
    const name = unescape(sm[0].match(/\bname="([^"]+)"/)?.[1] ?? "").trim();
    const rid = sm[0].match(/\br:id="([^"]+)"/)?.[1];
    const t = rid ? target.get(rid) : undefined;
    if (!name || !t) continue;
    const path = t.startsWith("/") ? t.slice(1) : `xl/${t.replace(/^\.\//, "")}`;
    const grid = parseSheetXml(await read(path), shared);
    const head = (grid[0] ?? []).map((h) => (h == null ? "" : String(h).trim()));
    const rows: Record<string, Cell>[] = [];
    for (const line of grid.slice(1)) {
      if (!line) continue;
      const rec: Record<string, Cell> = {};
      let any = false;
      head.forEach((h, i) => { if (h && !(h in rec)) { rec[h] = line[i] ?? null; if (line[i] != null) any = true; } });
      if (any) rows.push(rec);
    }
    out[name] = rows;
  }
  return out;
}
