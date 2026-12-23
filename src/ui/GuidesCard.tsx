"use client";
import { useRef, useState } from "react";
import { askConfirm, FilePick, IntCard, toast } from "./components";
import { dateTime, num } from "./format";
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
    <IntCard title="Гайди · ManyChat" state={data ? (data.guides.length ? `Гайдів: ${data.guides.length}` : "Ще немає") : undefined} ok={!!data?.guides.length}>
      {!adding && <button className="btn btn-sm btn-primary" style={{ marginBottom: 12 }} onClick={() => setAdding(true)}>Додати гайд</button>}
      {adding && <GuideForm directions={directions ?? []} accounts={ig} onDone={() => { setAdding(false); reload(); }} onCancel={() => setAdding(false)} />}
      {!data ? <div className="muted small">Завантаження…</div> : data.guides.length === 0 && !adding ? <div className="small muted">Гайдів ще немає</div> : (
        <div className="guide-list">
          {data.guides.map((g) => <GuideRow key={g.id} g={g} base={data.base} directions={directions ?? []} accounts={ig} onChanged={reload} />)}
        </div>
      )}
      {data && (
          <details className="guide-help">
            <summary>Зовнішній запит для ManyChat Pro</summary>
            <div className="int-row"><div className="label">Адреса (POST)</div>
              <div className="int-main"><code className="int-code">{data.hook}</code><button className="btn btn-sm" onClick={() => copy(data.hook)}>Копіювати</button></div></div>
            {(() => {
              const body = JSON.stringify({ guide: example?.slug ?? "islandiia", contact_id: "{{contact_id}}", username: "{{ig_username}}", name: "{{full_name}}" });
              return <div className="int-row"><div className="label">Тіло запиту</div>
                <div className="int-main"><code className="int-code">{body}</code><button className="btn btn-sm" onClick={() => copy(body)}>Копіювати</button></div></div>;
            })()}
          </details>
      )}
    </IntCard>
  );
}

function GuideRow({ g, base, directions, accounts, onChanged }: { g: Guide; base: string; directions: Direction[]; accounts: Account[]; onChanged: () => void }) {
  const [edit, setEdit] = useState(false);
  const url = `${base}/g/${g.slug}`;
  if (edit) return <GuideForm g={g} directions={directions} accounts={accounts} onDone={() => { setEdit(false); onChanged(); }} onCancel={() => setEdit(false)} />;
  const dir = directions.find((d) => d.id === g.directionId)?.name;
  return (
    <div className="guide-row">
      <div style={{ flex: 1, minWidth: 0 }}>
        <div className="ellipsis"><b>{g.country}</b>{g.title ? ` · ${g.title}` : ""}</div>
        <div className="small muted ellipsis">{[dir, g.fileName, mb(g.sizeBytes), `оновлено ${dateTime(g.updatedAt)}`].filter(Boolean).join(" · ")}</div>
        <div className="small ellipsis" style={{ margin: "2px 0" }}>
          {g.keywords.length ? <>Кодові слова: {g.keywords.map((k) => <span key={k} className="pill-soft" style={{ marginRight: 4 }}>{k}</span>)}</>
            : <span className="muted">Без кодових слів</span>}
        </div>
        <div className="guide-link"><a href={url} target="_blank" rel="noreferrer" className="small ellipsis">{url}</a>
          <button className="btn btn-xs btn-ghost" onClick={() => copy(url)}>Копіювати</button></div>
      </div>
      <div className="guide-stats small">
        <span>запросили <b>{num(g.requested)}</b></span><span>надіслано <b>{num(g.sent)}</b></span><span>відкрили <b>{num(g.opened)}</b></span>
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
  const [file, setFile] = useState<File | null>(null);
  async function save() {
    const fd = new FormData();
    fd.set("country", country); fd.set("title", title); fd.set("keywords", keywords); fd.set("directionId", dir); fd.set("channelAccountId", acc);
    if (file) fd.set("file", file);
    setBusy(true);
    try { await send(g ? `/api/guides/${g.id}` : "/api/guides", fd); toast(g ? "Збережено" : "Гайд додано"); onDone(); }
    catch (e) { toast((e as Error).message, true); }
    setBusy(false);
  }
  return (
    <div className="guide-form">
      <div className="field"><label className="label">Країна</label><input className="input" value={country} onChange={(e) => setCountry(e.target.value)} placeholder="Ісландія" /></div>
      <div className="field"><label className="label">Назва (необовʼязково)</label><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Гайд по Ісландії" /></div>
      <div className="field"><label className="label">Кодові слова через кому</label>
        <input className="input" value={keywords} onChange={(e) => setKeywords(e.target.value)} placeholder={country ? country.toLowerCase() : "грузія, georgia"} /></div>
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
      <div className="field"><label className="label">{g ? "Новий PDF (необовʼязково)" : "PDF"}</label><FilePick accept="application/pdf,.pdf" file={file} onPick={setFile} label="Обрати PDF" /></div>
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
