"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";

/** Завантаження з автооновленням (poll мс). reload() - примусово. */
export function useData<T>(url: string | null, poll?: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const urlRef = useRef(url);
  urlRef.current = url;
  const load = useCallback(async () => {
    if (!urlRef.current) return;
    const u = urlRef.current;
    try {
      const d = await api<T>(u);
      if (urlRef.current === u) { setData(d); setError(null); }
    } catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => {
    setData(null);
    if (!url) return;
    load();
    if (!poll) return;
    const t = setInterval(() => { if (document.visibilityState === "visible") load(); }, poll);
    return () => clearInterval(t);
  }, [url, poll, load]);
  return { data, error, reload: load, setData };
}

/** Довідники, що рідко змінюються: кешуються на сесію сторінки */
const cache = new Map<string, Promise<unknown>>();
export function useRef0<T>(url: string | null) {
  const [data, setData] = useState<T | null>(null);
  useEffect(() => {
    if (!url) return;
    if (!cache.has(url)) cache.set(url, api<T>(url).catch((e) => { cache.delete(url); throw e; }));
    (cache.get(url) as Promise<T>).then(setData).catch(() => {});
  }, [url]);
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
