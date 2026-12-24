"use client";
import { useEffect, useState } from "react";
import type { StarRow } from "../domain/stars";
import { api, ApiError } from "./api";
import { Avatar, PlatformIcon, toast } from "./components";
import { num, timeShort } from "./format";
import { canDo, useMe, useTabs } from "./Shell";
import { useData } from "./useData";

/** Зірочка на людині (запис 147). onChange: одразу після натискання, потім ще раз із saved = true, коли сервер зберіг або відмовив */
export function StarButton({ clientId, on, size = 18, onChange }: { clientId: string; on: boolean; size?: number; onChange: (on: boolean, saved: boolean) => void }) {
  const [now, setNow] = useState(on);
  useEffect(() => setNow(on), [on]);
  async function toggle() {
    const next = !now;
    setNow(next); onChange(next, false);
    try { await api(`/api/clients/${clientId}/star`, { method: "PUT", body: { on: next } }); }
    catch (e) { setNow(!next); onChange(!next, false); toast((e as ApiError).message, true); }
    onChange(next, true);
  }
  const label = now ? "Прибрати з обраних" : "Додати в обрані";
  return (
    <button className={`star ${now ? "on" : ""}`} aria-pressed={now} aria-label={label} title={label} onClick={(e) => { e.stopPropagation(); toggle(); }}>
      <svg width={size} height={size} viewBox="0 0 24 24" strokeWidth={1.8} strokeLinejoin="round" aria-hidden>
        <path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3l-5.6 2.9 1.1-6.2L3 9.6l6.2-.9L12 3Z" />
      </svg>
    </button>
  );
}

const SHORT = 8;

/** Мої обрані на «Сьогодні» і «Головній». Поки зірочок немає - блоку теж немає */
export function StarredList() {
  const me = useMe();
  const tabs = useTabs();
  const { data, reload, setData } = useData<StarRow[]>(canDo(me, "clients") ? "/api/stars" : null, 15000, { keep: true });
  const [all, setAll] = useState(false);
  if (!data?.length) return null;
  const open = (r: StarRow) => tabs.open(r.clientId, r.name, r.dealId ? { deal: r.dealId } : undefined);
  return (
    <section className="card today-list starred-list">
      <header><h2>Обрані</h2><span className="col-count">{num(data.length)}</span></header>
      {(all ? data : data.slice(0, SHORT)).map((r) => (
        <div key={r.clientId} className="today-row starred" onClick={() => open(r)}>
          <Avatar name={r.name} src={r.avatar} size="sm" />
          <div className="today-who">
            <a className="today-name ellipsis" href={`/clients/${r.clientId}${r.dealId ? `?deal=${r.dealId}` : ""}`} onClick={(e) => { e.preventDefault(); e.stopPropagation(); open(r); }}>{r.name}</a>
            <div className="small muted ellipsis">{[r.stage, r.about].filter(Boolean).join(" · ")}</div>
          </div>
          <div className="today-text"><span>{r.dir === "out" ? "Ви: " : ""}{r.text ?? ""}</span></div>
          <div className="today-when small muted">{r.platform && <PlatformIcon platform={r.platform} />}{timeShort(r.at)}</div>
          <div className="today-user">{r.unread > 0 && <span className="unread">{r.unread}</span>}</div>
          <StarButton clientId={r.clientId} on onChange={(on, saved) => { if (saved) reload(); else if (!on) setData(data.filter((x) => x.clientId !== r.clientId)); }} />
        </div>
      ))}
      {!all && data.length > SHORT && <button className="btn btn-sm btn-ghost today-more" onClick={() => setAll(true)}>Ще {num(data.length - SHORT)}</button>}
    </section>
  );
}
