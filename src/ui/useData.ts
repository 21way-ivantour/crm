"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useActive } from "./active";
import { api } from "./api";

/**
 * Завантаження з автооновленням (poll мс). reload() - примусово.
 * Щоб не перемальовувати екран щоразу, однакова відповідь не оновлює стан; запити не накладаються.
 * keep: при зміні адреси (догортання, фільтр) старі дані лишаються на екрані, поки не прийдуть нові.
 * Схований екран не опитує сервер; повернулись на нього - дані тихо оновлюються, старі лишаються на місці.
 * stamped: сервер віддає { stamp } і на ?stamp=<той самий> відповідає { unchanged: true } - без важких запитів.
 */
export function useData<T>(url: string | null, poll?: number, opts?: { stamped?: boolean; keep?: boolean }) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const urlRef = useRef(url);
  urlRef.current = url;
  const last = useRef<{ url: string | null; json: string; stamp: string | null }>({ url: null, json: "", stamp: null });
  const busy = useRef(false);
  const stamped = !!opts?.stamped;
  const keep = !!opts?.keep;
  const load = useCallback(async (polling = false) => {
    if (!urlRef.current) return;
    if (polling && busy.current) return;
    const u = urlRef.current;
    const stamp = polling && stamped && last.current.url === u ? last.current.stamp : null;
    busy.current = true;
    try {
      const d = await api<T>(stamp ? `${u}${u.includes("?") ? "&" : "?"}stamp=${encodeURIComponent(stamp)}` : u);
      if (urlRef.current !== u) return;
      setError(null);
      if (stamped && (d as { unchanged?: boolean })?.unchanged) return;
      const json = JSON.stringify(d);
      if (last.current.url === u && last.current.json === json) return;
      last.current = { url: u, json, stamp: (d as { stamp?: string })?.stamp ?? null };
      setData(d);
    } catch (e) { setError((e as Error).message); }
    finally { busy.current = false; }
  }, [stamped]);
  const reload = useCallback(() => load(false), [load]);
  useEffect(() => {
    if (!keep || !url) setData(null);
    last.current = { url: null, json: "", stamp: null };
    if (url) load(false);
  }, [url, load, keep]);
  const active = useActive();
  useEffect(() => {
    if (!active || !url || !poll) return;
    const t = setInterval(() => { if (document.visibilityState === "visible") load(true); }, poll);
    return () => clearInterval(t);
  }, [active, url, poll, load]);
  // Кнопка «Оновити дані» (запис 151): посередники відповіли - перечитуємо відкритий екран
  useEffect(() => {
    if (!active || !url) return;
    const on = () => { load(false); };
    window.addEventListener("crm:refreshed", on);
    return () => window.removeEventListener("crm:refreshed", on);
  }, [active, url, load]);
  const opened = useRef(false);
  useEffect(() => {
    if (!active) return;
    if (opened.current) load(true);
    opened.current = true;
  }, [active, load]);
  // Ручна зміна (оптимістичне оновлення): наступна відповідь сервера застосується в будь-якому разі
  const set = useCallback((v: T | null) => { last.current = { ...last.current, json: "" }; setData(v); }, []);
  // Дані ще від попередньої адреси (keep): екран показує їх приглушено, поки не прийшли нові
  return { data, error, reload, setData: set, stale: !!data && last.current.url !== url };
}

/** Довідники, що рідко змінюються: кешуються на сесію сторінки */
const cache = new Map<string, Promise<unknown>>();
export function useRef0<T>(url: string | null) {
  const [data, setData] = useState<T | null>(null);
  const active = useActive();
  useEffect(() => {
    if (!url || !active) return;
    if (!cache.has(url)) cache.set(url, api<T>(url).catch((e) => { cache.delete(url); throw e; }));
    (cache.get(url) as Promise<T>).then(setData).catch(() => {});
  }, [url, active]);
  return data;
}

/** Скинути кеш довідника (після зміни налаштувань воронок тощо) */
export function invalidateRef(url: string) { cache.delete(url); }

/**
 * Стан, що переживає перехід між сторінками (запис 72: фільтр на «Угоди» не скидається,
 * коли менеджер відкрив угоду й повернувся). Зберігається в браузері цього користувача.
 */
export function useStored<T>(key: string, initial: T): [T, (v: T) => void] {
  const [v, setV] = useState<T>(initial);
  // Читаємо після монтування, щоб серверна й браузерна розмітка збігалися
  useEffect(() => {
    try { const s = window.localStorage.getItem(key); if (s) setV(JSON.parse(s) as T); } catch { /* зіпсоване значення - лишаємо початкове */ }
  }, [key]);
  const set = useCallback((nv: T) => {
    setV(nv);
    try { window.localStorage.setItem(key, JSON.stringify(nv)); } catch { /* приватний режим */ }
  }, [key]);
  return [v, set];
}
