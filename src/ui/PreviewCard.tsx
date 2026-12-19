"use client";
import { useState } from "react";

/**
 * Превʼю як в Instagram (записи 118, 119): шапка, картинка, підпис, «Відкрити в Instagram».
 * Картинка - маленька копія з CRM (/api/previews/<ключ>), вантажиться окремо і ліниво, тому не гальмує переписку.
 */
export function PreviewCard({ previewKey, head, sub, caption, href, shape = "square", hrefLabel = "Відкрити в Instagram", note }: {
  previewKey?: string | null; head: string; sub?: string | null; caption?: string | null; href?: string | null;
  shape?: "square" | "story"; hrefLabel?: string; note?: string | null;
}) {
  const [failed, setFailed] = useState(false);
  const img = previewKey && !failed ? `/api/previews/${encodeURIComponent(previewKey)}` : null;
  const body = (
    <>
      <div className="ig-head">
        <span className="ig-ring" aria-hidden><span /></span>
        <div style={{ minWidth: 0 }}>
          <div className="ig-title ellipsis">{head}</div>
          {sub && <div className="ig-sub ellipsis">{sub}</div>}
        </div>
      </div>
      <div className={`ig-media ${shape}`}>
        {img ? <img src={img} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} />
          : <span className="ig-empty small">{shape === "story" ? "Історія вже недоступна" : "Без зображення"}</span>}
      </div>
      {caption && <div className="ig-caption small">{caption}</div>}
      {(href || note) && (
        <div className="ig-foot small">
          {href ? <span className="link-accent">{hrefLabel}</span> : null}
          {note && <span className="muted">{note}</span>}
        </div>
      )}
    </>
  );
  return href
    ? <a className={`ig-card ${shape}`} href={href} target="_blank" rel="noreferrer">{body}</a>
    : <div className={`ig-card ${shape}`}>{body}</div>;
}
