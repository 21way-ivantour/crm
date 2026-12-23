/** Офіційний курс валюти рекламного кабінету до EUR: Європейський центробанк, запасне джерело - Національний банк України */
const get = async (url: string) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`${new URL(url).host}: ${r.status}`);
  return r;
};

/** Скільки EUR коштує 1 одиниця валюти, за щоденним файлом ЄЦБ (там навпаки: скільки валюти за 1 EUR) */
export function parseEcb(xml: string, currency: string): number | null {
  const m = xml.match(new RegExp(`currency=['"]${currency}['"]\\s+rate=['"]([\\d.]+)['"]`));
  const perEur = Number(m?.[1]);
  return perEur > 0 ? 1 / perEur : null;
}

/** Те саме за курсами НБУ до гривні */
export function parseNbu(rows: { cc?: string; rate?: number }[], currency: string): number | null {
  const of = (cc: string) => (cc === "UAH" ? 1 : rows.find((r) => r.cc === cc)?.rate ?? 0);
  return of(currency) > 0 && of("EUR") > 0 ? of(currency) / of("EUR") : null;
}

export async function eurRate(currency: string): Promise<number | null> {
  try {
    const v = parseEcb(await (await get("https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml")).text(), currency);
    if (v) return v;
  } catch (e) { console.error("Курс ЄЦБ:", (e as Error).message); }
  return parseNbu(await (await get("https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?json")).json(), currency);
}
