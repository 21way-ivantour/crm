/** Одна й та сама фонова робота не йде двічі водночас у процесі: другий виклик чекає, поки завершиться перший */
const tails = new Map<string, Promise<unknown>>();
export function alone<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const run = (tails.get(key) ?? Promise.resolve()).then(fn, fn);
  tails.set(key, run.catch(() => undefined));
  return run;
}
