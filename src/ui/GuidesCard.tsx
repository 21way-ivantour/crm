"use client";
import { useRef, useState } from "react";
import { askConfirm, toast } from "./components";
import { dateTime } from "./format";
import type { Direction } from "./types";
import { useData, useRef0 } from "./useData";

type Guide = { id: string; country: string; slug: string; title: string | null; directionId: string | null; channelAccountId: string | null;
  fileName: string | null; sizeBytes: number | null; updatedAt: string; tagName: string | null; keywords: string[];
  requested: number; sent: number; opened: number; people: number };
type Data = { base: string; hook: string; guides: Guide[] };
type Account = { id: string; platform: string; name: string };

async function send(url: string, fd: FormData) {
  const res = await fetch(url, { method: "POST", body: fd });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.message ?? "Помилка запиту");
  return j;
}
async function copy(text: string) {
  try { await navigator.clipboard.writeText(text); toast("Скопійовано"); } catch { toast("Не вдалося скопіювати - виділіть і скопіюйте вручну", true); }
}
const mb = (n: number | null) => (n == null ? "" : n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} КБ` : `${(n / 1024 / 1024).toFixed(1)} МБ`);

/**
 * Гайди (записи 108, 113, 127): PDF у CRM, постійне посилання для кнопки ManyChat, мітка «Гайд: …».
 * Спрощена схема (127): CRM сама бачить у переписці кодове слово і відправку посилання - у ManyChat досить швидкої автоматизації.
 * Заміна PDF не змінює посилання - у ManyChat нічого переставляти не треба.
 */
export function GuidesCard({ accounts }: { accounts: Account[] }) {
  const { data, reload } = useData<Data>("/api/guides");
  const directions = useRef0<Direction[]>("/api/directions");
  const [adding, setAdding] = useState(false);
  const ig = accounts.filter((a) => a.platform === "instagram");
  const example = data?.guides[0];
  return (
    <div className="card">
      <div style={{ display: "flex", alignItems: "baseline", gap: 12 }}>
        <h3 style={{ flex: 1 }}>Гайди · ManyChat</h3>
        {!adding && <button className="btn btn-sm btn-primary" onClick={() => setAdding(true)}>Додати гайд</button>}
      </div>
      <div className="small muted" style={{ margin: "4px 0 12px" }}>
        PDF лежить у CRM, посилання вставляється в кнопку ManyChat. CRM сама бачить у переписці кодове слово (людина запросила гайд) і повідомлення з посиланням (гайд надіслано), ставить мітку «Гайд: …» і напрямок угоди. Новий PDF замість старого - посилання те саме. Статистика по кожному гайду - «Аналітика → Гайди».
      </div>
      {adding && <GuideForm directions={directions ?? []} accounts={ig} onDone={() => { setAdding(false); reload(); }} onCancel={() => setAdding(false)} />}
      {!data ? <div className="muted small">Завантаження…</div> : data.guides.length === 0 && !adding ? <div className="small muted">Гайдів ще немає</div> : (
        <div className="guide-list">
          {data.guides.map((g) => <GuideRow key={g.id} g={g} base={data.base} directions={directions ?? []} accounts={ig} onChanged={reload} />)}
        </div>
      )}
      {data && (
        <details className="guide-help">
          <summary>Як налаштувати в ManyChat</summary>
          <ol className="small">
            <li>Автоматизація → швидка автоматизація (працює на будь-якому тарифі). Тригер - відповідь на історію, коментар під постом або повідомлення в Direct; кодове слово - те саме, що в гайді тут.</li>
            <li>«DM із посиланням»: текст і кнопка, у кнопку - посилання з рядка гайду (кнопка «Копіювати»).</li>
            <li>«Вийти в ефір» і перевірити на собі: написати кодове слово. У рядку гайду зростуть «запросили» і «надіслано», у людини зʼявиться мітка.</li>
          </ol>
          <div className="small muted">Instagram, з якого ManyChat відповідає, має бути підключений до CRM - інакше CRM не бачить переписку.</div>
          <details className="guide-help" style={{ marginTop: 8 }}>
            <summary className="small">Для тарифу ManyChat Pro (необовʼязково): зовнішній запит</summary>
            <div className="int-row"><div className="label" style={{ margin: 0 }}>Адреса (POST)</div>
              <div style={{ display: "flex", gap: 8, flex: 1, minWidth: 0 }}><code className="int-code">{data.hook}</code><button className="btn btn-sm" onClick={() => copy(data.hook)}>Копіювати</button></div></div>
            {(() => {
              const body = JSON.stringify({ guide: example?.slug ?? "islandiia", contact_id: "{{contact_id}}", username: "{{ig_username}}", name: "{{full_name}}" });
              return <div className="int-row"><div className="label" style={{ margin: 0 }}>Тіло запиту</div>
                <div style={{ display: "flex", gap: 8, flex: 1, minWidth: 0 }}><code className="int-code">{body}</code><button className="btn btn-sm" onClick={() => copy(body)}>Копіювати</button></div></div>;
            })()}
          </details>
        </details>
      )}
    </div>
  );
}

function GuideRow({ g, base, directions, accounts, onChanged }: { g: Guide; base: string; directions: Direction[]; accounts: Account[]; onChanged: () => void }) {
  const [edit, setEdit] = useState(false);
  const url = `${base}/g/${g.slug}`;
  if (edit) return <GuideForm g={g} directions={directions} accounts={accounts} onDone={() => { setEdit(false); onChanged(); }} onCancel={() => setEdit(false)} />;
  const dir = directions.find((d) => d.id === g.directionId)?.name;
  return (
    <div className="guide-row">
      <div className="guide-icon" aria-hidden>PDF</div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div className="ellipsis"><b>{g.country}</b>{g.title ? ` · ${g.title}` : ""}</div>
        <div className="small muted ellipsis">{[dir, g.fileName, mb(g.sizeBytes), `оновлено ${dateTime(g.updatedAt)}`].filter(Boolean).join(" · ")}</div>
        <div className="small ellipsis" style={{ margin: "2px 0" }}>
          {g.keywords.length ? <>Кодові слова: {g.keywords.map((k) => <span key={k} className="pill-soft small" style={{ marginRight: 4 }}>{k}</span>)}</>
            : <span className="muted">Кодових слів немає - запити не рахуються</span>}
        </div>
        <div className="guide-link"><a href={url} target="_blank" rel="noreferrer" className="small ellipsis">{url}</a>
          <button className="btn btn-sm btn-ghost" onClick={() => copy(url)}>Копіювати</button></div>
      </div>
      <div className="guide-stats small" title="Людей, що написали кодове слово / кому пішло посилання / скільки разів відкрили">
        <span><b>{g.requested}</b> запросили</span><span><b>{g.sent}</b> надіслано</span><span><b>{g.opened}</b> відкрили</span>
      </div>
      <div style={{ display: "flex", gap: 6 }}>
        <button className="btn btn-sm" onClick={() => setEdit(true)}>Змінити</button>
        <button className="btn btn-sm btn-ghost" onClick={async () => {
          if (!(await askConfirm({ title: `Видалити гайд «${g.country}»?`, text: "Посилання перестане працювати. Мітки в людей лишаться.", ok: "Видалити", danger: true }))) return;
          const res = await fetch(`/api/guides/${g.id}`, { method: "DELETE" });
          if (res.ok) { toast("Гайд видалено"); onChanged(); } else toast("Не вдалося видалити", true);
        }}>Видалити</button>
      </div>
    </div>
  );
}

function GuideForm({ g, directions, accounts, onDone, onCancel }: { g?: Guide; directions: Direction[]; accounts: Account[]; onDone: () => void; onCancel: () => void }) {
  const [country, setCountry] = useState(g?.country ?? "");
  const [title, setTitle] = useState(g?.title ?? "");
  const [keywords, setKeywords] = useState(g ? g.keywords.join(", ") : "");
  const [dir, setDir] = useState(g?.directionId ?? "");
  const [acc, setAcc] = useState(g?.channelAccountId ?? "");
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  async function save() {
    const fd = new FormData();
    fd.set("country", country); fd.set("title", title); fd.set("keywords", keywords); fd.set("directionId", dir); fd.set("channelAccountId", acc);
    const f = file.current?.files?.[0];
    if (f) fd.set("file", f);
    setBusy(true);
    try { await send(g ? `/api/guides/${g.id}` : "/api/guides", fd); toast(g ? "Збережено" : "Гайд додано"); onDone(); }
    catch (e) { toast((e as Error).message, true); }
    setBusy(false);
  }
  return (
    <div className="guide-form">
      <div className="field"><label className="label">Країна</label><input className="input" value={country} onChange={(e) => setCountry(e.target.value)} placeholder="Ісландія" /></div>
      <div className="field"><label className="label">Назва (необовʼязково)</label><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Гайд по Ісландії" /></div>
      <div className="field"><label className="label">Кодові слова</label>
        <input className="input" value={keywords} onChange={(e) => setKeywords(e.target.value)} placeholder={country ? country.toLowerCase() : "грузія, georgia"} />
        <div className="small muted">Через кому, так само, як у ManyChat. Порожньо - назва країни.</div></div>
      <div className="field"><label className="label">Напрямок угоди</label>
        <select className="select" value={dir} onChange={(e) => setDir(e.target.value)}>
          <option value="">— не ставити —</option>
          {directions.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select></div>
      <div className="field"><label className="label">Акаунт Instagram</label>
        <select className="select" value={acc} onChange={(e) => setAcc(e.target.value)}>
          <option value="">— перший підключений —</option>
          {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select></div>
      <div className="field"><label className="label">{g ? "Новий PDF (необовʼязково)" : "PDF"}</label><input ref={file} type="file" accept="application/pdf,.pdf" className="input" /></div>
      <div style={{ display: "flex", gap: 8, alignItems: "end" }}>
        <button className="btn btn-primary" disabled={busy || !country.trim()} onClick={save}>{busy ? "Зберігаю…" : "Зберегти"}</button>
        <button className="btn btn-ghost" onClick={onCancel}>Скасувати</button>
      </div>
    </div>
  );
}

/** Гайди в картці клієнта: який гайд і чи відкривав */
export function ClientGuides({ clientId }: { clientId: string }) {
  const { data } = useData<{ country: string; title: string | null; slug: string; kind: string; at: string }[]>(`/api/clients/${clientId}/guides`);
  if (!data || data.length === 0) return null;
  const by = new Map<string, { country: string; requested?: string; sent?: string; opened?: string }>();
  for (const e of [...data].reverse()) {
    const x = by.get(e.slug) ?? { country: e.title ? `${e.country} · ${e.title}` : e.country };
    if (e.kind === "sent") x.sent = e.at; else if (e.kind === "requested") x.requested = e.at; else x.opened = e.at;
    by.set(e.slug, x);
  }
  const d = (s?: string) => (s ? new Date(s).toLocaleDateString("uk-UA") : "");
  return (
    <div className="client-guides">
      {[...by.entries()].map(([slug, x]) => (
        <span key={slug} className="pill-soft small" title={[x.requested && `запросив ${d(x.requested)}`, x.sent && `надіслано ${d(x.sent)}`, x.opened && `відкрив ${d(x.opened)}`].filter(Boolean).join(", ")}>
          Гайд: {x.country}{x.opened ? " · відкрив" : x.sent ? " · надіслано" : x.requested ? " · запросив" : ""}
        </span>
      ))}
    </div>
  );
}
