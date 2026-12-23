"use client";
import { useState } from "react";
import { num, percent } from "./format";
import type { Direction } from "./types";
import { useData, useRef0, useStored } from "./useData";

type Step = { code: string; name: string; reached: number; now: number; fromPrev: number | null; fromStart: number | null };
type Path = { total: number; steps: Step[]; base: number; subscribedNow: number };

/**
 * Шлях клієнта (запис 112): скільки людей дійшло до кожного кроку за період і яка конверсія між кроками.
 * Одна серія - один колір; ширина смуги = частка від звернень. Вузьке місце навмисно не підсвічуємо.
 */
export function PathFunnel({ from, to }: { from: string; to: string }) {
  const directions = useRef0<Direction[]>("/api/directions");
  const [dir, setDir] = useStored("path.dir", "");
  const [source, setSource] = useStored("path.source", "");
  const [hover, setHover] = useState<number | null>(null);
  const url = `/api/analytics/path?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}${dir ? `&direction=${dir}` : ""}${source ? `&source=${source}` : ""}`;
  const { data } = useData<Path>(url);
  const steps = data?.steps ?? [];

  return (
    <div className="card">
      <div className="card-head">
        <h3>Шлях клієнта</h3>
        <select className="select sm" style={{ width: 200 }} value={dir} onChange={(e) => setDir(e.target.value)} aria-label="Напрямок">
          <option value="">Усі напрямки</option>
          {directions?.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          <option value="none">Без напрямку</option>
        </select>
        <div className="seg" role="tablist" aria-label="Джерело">
          {[["", "Усі"], ["ads", "Реклама"], ["organic", "Органіка"]].map(([k, v]) => (
            <button key={k} role="tab" aria-selected={source === k} className={source === k ? "on" : ""} onClick={() => setSource(k!)}>{v}</button>
          ))}
        </div>
      </div>

      {!data ? <div className="muted" style={{ padding: "24px 0" }}>Завантаження…</div> : data.total === 0 ? (
        <div className="muted" style={{ padding: "32px 0", textAlign: "center" }}>За цей період нових звернень немає</div>
      ) : (
        <ol className="path" onMouseLeave={() => setHover(null)}>
          {steps.map((s, i) => {
            const w = data.total ? Math.max(s.reached / data.total, 0) : 0;
            return (
              <li key={s.code} className={`path-row ${hover === i ? "on" : ""}`} onMouseEnter={() => setHover(i)}>
                {i > 0 && (
                  <div className="path-conv small muted" aria-hidden={s.fromPrev == null}>
                    {s.fromPrev != null ? `↓ ${percent(s.fromPrev)}` : ""}
                  </div>
                )}
                <div className="path-line">
                  <div className="path-name">
                    <span className="ellipsis">{s.name}</span>
                    <span className="small muted">зараз {num(s.now)}</span>
                  </div>
                  <div className="path-track" aria-label={`${s.name}: ${s.reached} (${s.fromStart ?? 0}% від звернень)`}>
                    {s.reached > 0 && <span className="path-bar" style={{ width: `${w * 100}%` }} />}
                  </div>
                  <div className="path-val">
                    <b>{num(s.reached)}</b>
                    <span className="small muted">{s.fromStart == null ? "" : percent(s.fromStart)}</span>
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {data && (data.base > 0 || data.subscribedNow > 0) && (
        <div className="small muted" style={{ marginTop: 12 }}>
          Зараз у «Базі клієнтів» {num(data.base)} · підписалися і ще не написали {num(data.subscribedNow)}
        </div>
      )}
    </div>
  );
}
