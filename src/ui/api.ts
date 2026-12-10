"use client";
/** Запити до API з українськими помилками; 401 → на сторінку входу */
export class ApiError extends Error {
  constructor(public code: string, message: string, public status: number, public details?: unknown) { super(message); }
}

export async function api<T = any>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(path, {
    method: init?.method ?? (init?.body !== undefined ? "POST" : "GET"),
    headers: init?.body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    cache: "no-store",
  });
  const j = await res.json().catch(() => ({}));
  if (res.status === 401 && typeof window !== "undefined") { location.href = "/login"; }
  if (res.status === 403 && j?.error === "must_change_password" && typeof window !== "undefined") { location.href = "/password"; }
  if (!res.ok) throw new ApiError(j.error ?? "error", j.message ?? "Помилка запиту", res.status, j.details);
  return j as T;
}
