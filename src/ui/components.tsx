"use client";
import { useEffect, useState, type ReactNode } from "react";
import { initials, toneFor } from "./format";
import { INQUIRY, INQUIRY_COLOR, PLATFORM } from "./labels";

const P: Record<string, string> = {
  chat: "M21 12a8 8 0 0 1-11.8 7L4 20l1-4.2A8 8 0 1 1 21 12Z",
  board: "M4 4h4v16H4zM10 4h4v10h-4zM16 4h4v13h-4z",
  users: "M16 19v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1M9 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM22 19v-1a4 4 0 0 0-3-3.9M16 4.1a3 3 0 0 1 0 5.8",
  check: "M9 11l3 3 8-8M20 12v6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h9",
  chart: "M3 3v18h18M7 15l4-4 3 3 5-6",
  alert: "M12 9v4M12 17h.01M10.3 3.9 2 18a2 2 0 0 0 1.7 3h16.6a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z",
  shield: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z",
  logout: "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9",
  search: "M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16ZM21 21l-4.3-4.3",
  send: "M22 2 11 13M22 2l-7 20-4-9-9-4 20-7Z",
  lock: "M7 11V7a5 5 0 0 1 10 0v4M5 11h14v10H5z",
  clip: "m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48",
  plus: "M12 5v14M5 12h14",
  x: "M18 6 6 18M6 6l12 12",
  back: "M15 18l-6-6 6-6",
  link: "M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7",
  merge: "M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM18 9a9 9 0 0 1-9 9",
  map: "M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2ZM9 4v14M15 6v14",
  clock: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20ZM12 6v6l4 2",
  home: "M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1v-9.5Z",
  layers: "M12 2 2 7l10 5 10-5-10-5ZM2 17l10 5 10-5M2 12l10 5 10-5",
  chevronRight: "M9 18l6-6-6-6",
  gear: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z",
  trash: "M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6",
  filter: "M22 3H2l8 9.5V19l4 2v-8.5L22 3Z",
  note: "M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9l-6-6ZM14 3v6h6M8 13h8M8 17h5",
  external: "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6M15 3h6v6M10 14 21 3",
  download: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3",
  down: "m6 9 6 6 6-6",
  instagram: "M7 3h10a4 4 0 0 1 4 4v10a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V7a4 4 0 0 1 4-4ZM12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM17 7h.01",
  facebook: "M17 3h-3a4 4 0 0 0-4 4v14M7 12h8",
  phone: "M21 16.5v3a2 2 0 0 1-2.2 2A17 17 0 0 1 2.5 5.2 2 2 0 0 1 4.5 3h3l2 5-2 1.5a12 12 0 0 0 6 6l1.5-2 5 2Z",
  mail: "M3 6h18v12H3zM3 7l9 6 9-6",
  globe: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18",
  star: "m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3l-5.6 2.9 1.1-6.2L3 9.6l6.2-.9L12 3Z",
  plane: "M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2Z",
  refresh: "M21 12a9 9 0 1 1-2.6-6.4M21 3v6h-6",
  reply: "M9 14 4 9l5-5M4 9h10a6 6 0 0 1 6 6v4",
  pencil: "M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5Z",
  folder: "M3 6a2 2 0 0 1 2-2h4l2 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6Z",
  pin: "M12 17v5M9 10.8V4h6v6.8l3 3.2H6l3-3.2Z",
};

export function Icon({ name, size = 20, stroke = 1.8 }: { name: keyof typeof P; size?: number; stroke?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={P[name]} />
    </svg>
  );
}

export function Avatar({ name, platform, size, src }: { name: string | null | undefined; platform?: string | null; size?: "xs" | "sm" | "lg"; src?: string | null }) {
  const p = platform ? PLATFORM[platform] : null;
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [src]);
  return (
    <div className={`avatar ${size ?? ""}`} style={toneFor(name ?? "?")}>
      {src && !broken
        // Аватарка з Instagram/Facebook; якщо посилання застаріло - показуємо ініціали
        ? <img src={src} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setBroken(true)} />
        : initials(name)}
      {p && <span className="platform" style={{ background: p.color }} title={p.name}><Icon name={p.icon} size={9} stroke={2.6} /></span>}
    </div>
  );
}

export function SourcePill({ type }: { type: string | null | undefined }) {
  if (!type) return null;
  return <span className="pill ellipsis"><span className="dot" style={{ background: INQUIRY_COLOR[type] ?? "var(--muted)" }} />{INQUIRY[type] ?? type}</span>;
}

/** Значок месенджера його кольором; текст поруч лишається чорним, щоб його було легко читати */
export function PlatformIcon({ platform, size = 12 }: { platform: string; size?: number }) {
  const p = PLATFORM[platform];
  return p ? <span style={{ color: p.color, display: "inline-grid" }}><Icon name={p.icon} size={size} stroke={2.2} /></span> : null;
}

export function PlatformPill({ platform }: { platform: string }) {
  const p = PLATFORM[platform];
  if (!p) return null;
  return <span className="pill"><PlatformIcon platform={platform} />{p.name}</span>;
}

export function Modal({ title, onClose, children, footer, wide }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" style={wide ? { maxWidth: 860 } : undefined} role="dialog" aria-label={title}>
        <div className="modal-head"><h2>{title}</h2><button className="icon-btn" onClick={onClose} aria-label="Закрити"><Icon name="x" size={18} /></button></div>
        {children}
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

/** Вибір файлу кнопкою системи замість стандартного поля браузера */
export function FilePick({ accept, file, onPick, label = "Обрати файл" }: { accept: string; file: File | null; onPick: (f: File | null) => void; label?: string }) {
  return (
    <label className="btn file-pick">
      <Icon name="clip" size={16} /><span className="ellipsis">{file ? file.name : label}</span>
      <input type="file" accept={accept} onChange={(e) => { onPick(e.target.files?.[0] ?? null); e.target.value = ""; }} />
    </label>
  );
}

/** Сервіс - рядок, що розгортається: стан видно одразу, ключі й адреси - всередині */
export function IntCard({ title, state, ok, children }: { title: string; state?: string; ok?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`card int ${open ? "open" : ""}`}>
      <button className="int-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <h3>{title}</h3>
        {state && <span className={`pill ${ok ? "pill-accent" : ""}`}>{state}</span>}
        <span className="int-caret" aria-hidden><Icon name="down" size={16} /></span>
      </button>
      {open && <div className="int-body">{children}</div>}
    </div>
  );
}

let pushToast: ((t: { text: string; error?: boolean }) => void) | null = null;
export function toast(text: string, error = false) { pushToast?.({ text, error }); }

export function Toaster() {
  const [t, setT] = useState<{ text: string; error?: boolean } | null>(null);
  useEffect(() => {
    pushToast = (x) => { setT(x); setTimeout(() => setT(null), 3500); };
    return () => { pushToast = null; };
  }, []);
  return t ? <div className={`toast ${t.error ? "error" : ""}`}>{t.text}</div> : null;
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

// ---------- Власні вікна підтвердження і введення замість вікон браузера (запис 29) ----------
type DialogReq =
  | { kind: "confirm"; title: string; text?: string; ok?: string; danger?: boolean; resolve: (v: boolean) => void }
  | { kind: "prompt"; title: string; text?: string; label?: string; initial?: string; placeholder?: string; ok?: string; required?: boolean; multiline?: boolean; resolve: (v: string | null) => void };
let pushDialog: ((d: DialogReq) => void) | null = null;

/** Підтвердження дією: await askConfirm({ title, text }) → true/false */
export function askConfirm(o: { title: string; text?: string; ok?: string; danger?: boolean }): Promise<boolean> {
  return new Promise((resolve) => (pushDialog ? pushDialog({ kind: "confirm", ...o, resolve }) : resolve(false)));
}
/** Поле введення: await askText({ title, label }) → рядок або null (скасовано) */
export function askText(o: { title: string; text?: string; label?: string; initial?: string; placeholder?: string; ok?: string; required?: boolean; multiline?: boolean }): Promise<string | null> {
  return new Promise((resolve) => (pushDialog ? pushDialog({ kind: "prompt", ...o, resolve }) : resolve(null)));
}

export function DialogHost() {
  const [d, setD] = useState<DialogReq | null>(null);
  const [v, setV] = useState("");
  useEffect(() => {
    pushDialog = (x) => { setV(x.kind === "prompt" ? x.initial ?? "" : ""); setD(x); };
    return () => { pushDialog = null; };
  }, []);
  if (!d) return null;
  const close = (ok: boolean) => {
    if (d.kind === "confirm") d.resolve(ok);
    else d.resolve(ok ? v.trim() : null);
    setD(null);
  };
  const disabled = d.kind === "prompt" && d.required !== false && !v.trim();
  return (
    <Modal title={d.title} onClose={() => close(false)} footer={<>
      <button className="btn btn-ghost" onClick={() => close(false)}>Скасувати</button>
      <button className={`btn ${d.kind === "confirm" && d.danger ? "btn-danger" : "btn-primary"}`} disabled={disabled} autoFocus={d.kind === "confirm"} onClick={() => close(true)}>
        {d.ok ?? (d.kind === "confirm" ? "Так" : "Зберегти")}
      </button>
    </>}>
      {d.text && <p style={{ marginTop: 0 }}>{d.text}</p>}
      {d.kind === "prompt" && (
        <label className="field" style={{ display: "block" }}>
          {d.label && <span className="label">{d.label}</span>}
          {d.multiline
            ? <textarea className="input" rows={3} autoFocus value={v} placeholder={d.placeholder} onChange={(e) => setV(e.target.value)} />
            : <input className="input" autoFocus value={v} placeholder={d.placeholder} onChange={(e) => setV(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && !disabled) close(true); }} />}
        </label>
      )}
    </Modal>
  );
}
