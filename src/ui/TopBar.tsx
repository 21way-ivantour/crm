"use client";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useRouter } from "next/navigation";
import type { FoundClient, FoundDeparture } from "../domain/search";
import { api, ApiError } from "./api";
import { Avatar, Icon, toast } from "./components";
import { timeShort } from "./format";
import { canDo, useMe, useTabs } from "./Shell";

/** Верхній рядок усіх сторінок (запис 151): пошук людини чи виїзду і «Оновити дані» */
export function TopBar() {
  const me = useMe();
  return (
    <div className="topbar">
      {canDo(me, "clients") ? <GlobalSearch /> : <span />}
      <RefreshButton />
    </div>
  );
}

type Found = { clients: FoundClient[]; departures: FoundDeparture[] };

function GlobalSearch() {
  const tabs = useTabs();
  const router = useRouter();
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Found | null>(null);
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const term = q.trim();
  useEffect(() => {
    if (term.length < 2) { setFound(null); return; }
    let alive = true;
    const t = setTimeout(() => api<Found>(`/api/search?q=${encodeURIComponent(term)}`).then((r) => { if (alive) { setFound(r); setAt(0); } }).catch(() => {}), 200);
    return () => { alive = false; clearTimeout(t); };
  }, [term]);
  useEffect(() => {
    const click = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    // «/» - у пошук з будь-якої сторінки, якщо людина зараз не пише
    const key = (e: globalThis.KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.key !== "/" || e.ctrlKey || e.metaKey || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable) return;
      e.preventDefault(); input.current?.focus();
    };
    document.addEventListener("mousedown", click); document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", click); document.removeEventListener("keydown", key); };
  }, []);
  const items: ({ c: FoundClient } | { d: FoundDeparture })[] = [...(found?.clients ?? []).map((c) => ({ c })), ...(found?.departures ?? []).map((d) => ({ d }))];
  function go(i: (typeof items)[number] | undefined) {
    if (!i) return;
    setOpen(false); setQ(""); input.current?.blur();
    if ("c" in i) tabs.open(i.c.id, i.c.displayName, i.c.dealId ? { deal: i.c.dealId } : undefined);
    else router.push(`/departures/${i.d.id}`);
  }
  function onKey(e: KeyboardEvent) {
    if (e.key === "ArrowDown") { e.preventDefault(); setAt((x) => Math.min(x + 1, items.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setAt((x) => Math.max(x - 1, 0)); }
    else if (e.key === "Enter") go(items[at]);
    else if (e.key === "Escape") { setOpen(false); input.current?.blur(); }
  }
  return (
    <div className="gsearch" ref={box}>
      <Icon name="search" size={16} />
      <input ref={input} className="input" value={q} placeholder="Знайти людину або виїзд: імʼя, телефон, @нік, № договору" aria-label="Пошук" role="combobox" aria-expanded={open && !!found}
        onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onKeyDown={onKey} />
      {open && found && term.length >= 2 && (
        <div className="gsearch-list" role="listbox">
          {!items.length && <div className="muted" style={{ padding: "10px 12px" }}>Нікого не знайдено</div>}
          {items.map((i, n) => {
            const on = { className: `gsearch-item ${n === at ? "on" : ""}`, role: "option", "aria-selected": n === at, onMouseEnter: () => setAt(n), onClick: () => go(i) };
            if ("d" in i) return (
              <button key={i.d.id} {...on}><span className="gsearch-ico"><Icon name="map" size={16} /></span><b className="ellipsis">{i.d.title}</b>
                <span className="small muted">{i.d.startDate ? new Date(`${i.d.startDate}T12:00:00`).toLocaleDateString("uk-UA") : ""}</span></button>
            );
            return (
              <button key={i.c.id} {...on}><Avatar name={i.c.displayName} src={i.c.avatarUrl} size="sm" />
                <span className="gsearch-name"><b className="ellipsis">{i.c.displayName}</b><span className="small muted ellipsis">{[i.c.username && `@${i.c.username.replace(/^@/, "")}`, i.c.primaryPhone].filter(Boolean).join(" · ")}</span></span>
                {i.c.unread > 0 && <span className="unread">{i.c.unread}</span>}
                <span className="small muted gsearch-side">{i.c.excluded ? "Поза воронкою" : i.c.stage ? `${i.c.pipeline} · ${i.c.stage}` : ""}{i.c.trips ? ` · турів ${i.c.trips}` : ""}</span></button>
            );
          })}
        </div>
      )}
    </div>
  );
}

type Source = { key: string; label: string; at: string | null; state: "wait" | "run" | "ok" | "error"; text: string | null };
type Status = { running: boolean; finishedAt: string | null; by: string | null; sources: Source[] };

function RefreshButton() {
  const [s, setS] = useState<Status | null>(null);
  const [open, setOpen] = useState(false);
  const was = useRef(false);
  const mine = useRef(false);
  const box = useRef<HTMLDivElement>(null);
  const take = useCallback((r: Status) => {
    setS(r);
    if (was.current && !r.running) {
      // Нові дані вже в CRM - відкритий екран перечитує себе одразу
      window.dispatchEvent(new Event("crm:refreshed"));
      if (mine.current) {
        const bad = r.sources.filter((x) => x.state === "error");
        toast(bad.length ? `Не оновилось: ${bad.map((x) => x.label).join(", ")}` : "Дані оновлено", bad.length > 0);
        mine.current = false;
      }
    }
    was.current = r.running;
  }, []);
  const running = !!s?.running;
  useEffect(() => {
    let alive = true;
    const load = () => api<Status>("/api/refresh").then((r) => alive && take(r)).catch(() => {});
    const seen = () => { if (document.visibilityState === "visible") load(); };
    load();
    const t = setInterval(seen, running ? 1500 : 30_000);
    document.addEventListener("visibilitychange", seen);
    return () => { alive = false; clearInterval(t); document.removeEventListener("visibilitychange", seen); };
  }, [running, take]);
  useEffect(() => {
    if (!open) return;
    const click = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", click);
    return () => document.removeEventListener("mousedown", click);
  }, [open]);
  async function run() {
    mine.current = true;
    try { const r = await api<Status>("/api/refresh", { method: "POST" }); if (r.running) take(r); else { mine.current = false; setS(r); toast("Щойно оновлено"); } }
    catch (e) { mine.current = false; toast((e as ApiError).message, true); }
  }
  const sources = s?.sources ?? [];
  const failed = sources.some((x) => x.state === "error");
  // Найстаріше з підключень: усе на екрані не старше за цей час
  const oldest = sources.map((x) => x.at).filter((x): x is string => !!x).sort()[0];
  const done = sources.filter((x) => x.state === "ok" || x.state === "error").length;
  return (
    <div className="refresh" ref={box}>
      {s && <button className={`refresh-when small ${failed && !running ? "bad" : ""}`} onClick={() => setOpen(!open)} aria-expanded={open} title="Коли оновлено кожне підключення">
        {running ? `Оновлюю ${done} з ${sources.length}` : failed ? "Оновилось не все" : oldest ? `Дані на ${timeShort(oldest)}` : ""}
      </button>}
      <button className="btn btn-sm" onClick={run} disabled={running}><span className={running ? "spin" : "refresh-ico"}><Icon name="refresh" size={15} /></span>{running ? "Оновлюю…" : "Оновити дані"}</button>
      {open && (
        <div className="refresh-pop">
          {sources.map((x) => (
            <div key={x.key} className="refresh-row">
              <span className={`dot ${x.state}`} />
              <span style={{ flex: 1, minWidth: 0 }}><b>{x.label}</b>{x.text && <span className={`small ${x.state === "error" ? "error-text" : "muted"}`} style={{ display: "block", margin: 0 }}>{x.text}</span>}</span>
              <span className="small muted">{x.state === "run" ? "оновлюю…" : x.state === "wait" ? "чекає" : x.at ? timeShort(x.at) : "—"}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
