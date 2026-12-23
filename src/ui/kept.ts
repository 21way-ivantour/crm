/** Скільки карток тримаємо відкритими одночасно: далі зникає та, до якої найдовше не заходили */
export const KEEP = { clients: 8, departures: 3 } as const;
type Kind = keyof typeof KEEP;
export const cardOf = (path: string): { kind: Kind; id: string } | null => {
  const m = /^\/(clients|departures)\/([^/]+)$/.exec(path);
  return m ? { kind: m[1] as Kind, id: m[2]! } : null;
};

export type Kept = { path: string; seen: number };
/** Додати екран або позначити щойно відкритим. Порядок у списку не змінюється: переставлений вузол втратив би прокрутку */
export function visit(list: Kept[], path: string): Kept[] {
  const n = Math.max(0, ...list.map((x) => x.seen)) + 1;
  const next = list.some((x) => x.path === path) ? list.map((x) => (x.path === path ? { path, seen: n } : x)) : [...list, { path, seen: n }];
  const drop = new Set<string>();
  for (const kind of Object.keys(KEEP) as Kind[]) {
    next.filter((x) => cardOf(x.path)?.kind === kind).sort((a, b) => b.seen - a.seen).slice(KEEP[kind]).forEach((x) => drop.add(x.path));
  }
  return next.filter((x) => !drop.has(x.path));
}
