"use client";
import { useEffect, useState } from "react";
import { api, ApiError } from "./api";
import { askConfirm, askText, Empty, FilePick, IntCard, PlatformPill, toast } from "./components";
import { dateTime, num } from "./format";
import { GuidesCard } from "./GuidesCard";
import { useTabs } from "./Shell";
import type { UserLite } from "./types";
import { useActive } from "./active";
import { useData, useRef0 } from "./useData";

type Key = { key: string; label: string; kind: "api" | "webhook"; source: "db" | "env" | null; preview: string | null };
type Account = { id: string; provider: string; platform: string; externalId: string; name: string; isActive: boolean; lastEventAt: string | null; ownerUserId?: string | null };
type Job = { id: string; channelAccountId: string; status: "queued" | "running" | "done" | "failed"; chatsFound: number; error: string | null; createdAt: string; finishedAt: string | null };
type Sync = { jobs: Job[]; counts: { id: string; total: number; synced: number }[] };
type KommoJob = { id: string; status: "queued" | "running" | "done" | "failed"; total: number; leads: number; contacts: number; clientsCreated: number; clientsLinked: number; deals: number; error: string | null; createdAt: string; finishedAt: string | null };
type Backup = { okAt?: string | null; failedAt?: string | null; error?: string | null; running?: boolean; requestedAt?: string | null; dbBytes?: number; filesBytes?: number; deals?: number; messages?: number; canDownload: boolean };
type Data = { backup: Backup; bookingSheet?: { at: string; bookings?: number } | null; sheet: SheetLink; kommo?: KommoJob | null; kommoPeople?: KommoPeople; keys: Key[]; webhooks: Record<"zernio" | "unipile" | "chatplace" | "tilda" | "mcp", string>; accounts: Account[]; sync: Sync; ads?: { total: number; active: number; synced: string | null }; previews?: { count: number; bytes: number } };

const ZERNIO_EVENTS = "message.received, message.sent, message.edited, message.deleted, reaction.received, comment.received, referral.received, conversation.started";
const UNIPILE_EVENTS = "message.new, message.update, message.delete, message.reaction.new, chat.update, account.status.running, account.status.disconnected, account.status.errored";

async function action(b: { action: string; accountId?: string }) {
  return api<{ ok: boolean; found?: number; added?: number; ads?: number; pipeline?: string; stages?: number; merged?: number; skipped?: number }>("/api/admin/integrations/actions", { body: b });
}

async function copy(text: string) {
  try { await navigator.clipboard.writeText(text); toast("Скопійовано"); } catch { toast("Не вдалося скопіювати - виділіть і скопіюйте вручну", true); }
}

/** Інтеграції: ключі посередників вводяться тут, без терміналу. Адреси вебхуків - готові до копіювання. */
export function IntegrationsScreen() {
  const { data, error, reload } = useData<Data>("/api/admin/integrations");
  if (error) return <div className="page"><Empty>{error}</Empty></div>;
  if (!data) return <div className="page muted">Завантаження…</div>;
  const k = (name: string) => data.keys.find((x) => x.key === name)!;
  const igAccounts = data.accounts.filter((a) => a.platform === "instagram" && a.provider === "zernio");
  const keyState = (name: string) => (k(name).source ? { state: "Підключено", ok: true } : { state: "Немає ключа" });

  return (
    <div className="page">
      <div className="page-head"><h1>Інтеграції</h1></div>

      <div className="card" style={{ marginBottom: 20 }}>
        <h3 style={{ marginBottom: 8 }}>Акаунти</h3>
        {data.accounts.length === 0 ? <div className="small muted">Поки жодного</div> : data.accounts.map((a) => <AccountRow key={a.id} a={a} sync={data.sync} onSaved={reload} />)}
      </div>

      <IntCard title="Instagram, Facebook, WhatsApp · Zernio" {...keyState("ZERNIO_API_KEY")}>
        <KeyRow k={k("ZERNIO_API_KEY")} onSaved={reload} placeholder="Ключ API з кабінету Zernio" />
        <CopyRow label="Адреса вебхука" value={data.webhooks.zernio} />
        <SecretRow k={k("ZERNIO_WEBHOOK_SECRET")} onDone={reload} />
        <CopyRow label="Події" value={ZERNIO_EVENTS} />
        <div className="int-row">
          <div className="label">Рекламний кабінет</div>
          <div className="int-main small">
            {data.ads?.total ? `Оголошень ${num(data.ads.total)}, активних ${num(data.ads.active)}, оновлено ${data.ads.synced ? dateTime(data.ads.synced) : "—"}` : "Оголошень ще немає"}
          </div>
          <RunButton label="Оновити зараз" busyLabel="Оновлюю…" run={async () => { const r = await action({ action: "ads_sync" }); toast(`Оголошень отримано: ${r.ads ?? 0}`); reload(); }} />
        </div>
      </IntCard>

      <IntCard title="Telegram · Unipile" {...keyState("UNIPILE_API_KEY")}>
        <KeyRow k={k("UNIPILE_API_KEY")} onSaved={reload} placeholder="Ключ API з кабінету Unipile" />
        <div className="int-row">
          <div className="label">Дії</div>
          <div className="int-main">
            <RunButton label="Підключити вебхук" busyLabel="Підключаю…" run={async () => { await action({ action: "unipile_webhook" }); toast("Вебхук у Unipile створено"); reload(); }} />
            <RunButton label="Знайти акаунти" busyLabel="Шукаю…" run={async () => { const r = await action({ action: "unipile_accounts" }); toast(`Знайдено акаунтів: ${r.found ?? 0}, нових: ${r.added ?? 0}`); reload(); }} />
          </div>
        </div>
        <CopyRow label="Адреса вебхука" value={data.webhooks.unipile} />
        <CopyRow label="Події" value={UNIPILE_EVENTS} />
        <KeyRow k={k("UNIPILE_WEBHOOK_SECRET")} onSaved={reload} placeholder="Секрет вебхука з кабінету Unipile" />
      </IntCard>

      <GuidesCard accounts={data.accounts} />

      <BookingSheetImport last={data.bookingSheet ?? null} sheet={data.sheet} onDone={reload} />

      <IntCard title="Сайт на Tilda">
        <CopyRow label="Адреса вебхука" value={data.webhooks.tilda} />
        <SecretRow k={k("TILDA_WEBHOOK_SECRET")} onDone={reload} hidden />
      </IntCard>

      <IntCard title="ChatPlace · підписки">
        <CopyRow label="Адреса (POST)" value={data.webhooks.chatplace} />
        {igAccounts.map((a) => (
          <CopyRow key={a.id} label={`Тіло для ${a.name}`} value={JSON.stringify({ event: "subscription", subscriber_id: "{{id}}", username: "{{username}}", name: "{{name}}", account: a.externalId, trigger: "ТУР" })} />
        ))}
        <SecretRow k={k("CHATPLACE_WEBHOOK_SECRET")} onDone={reload} hidden />
      </IntCard>

      <KommoCard data={data} k={k} reload={reload} />

      <ArchiveImport accounts={data.accounts.filter((a) => a.platform === "instagram")} />

      <BackupCard b={data.backup} reload={reload} />

      <IntCard title="Claude">
        <CopyRow label="Адреса коннектора" value={data.webhooks.mcp} />
        <SecretRow k={k("MCP_TOKEN")} onDone={reload} hidden />
      </IntCard>
    </div>
  );
}

const size = (n: number | undefined) => (!n ? "0 МБ" : n < 1048576 ? `${Math.max(1, Math.round(n / 1024))} КБ` : n < 1073741824 ? `${Math.round(n / 1048576)} МБ` : `${(n / 1073741824).toFixed(1).replace(".", ",")} ГБ`);

/** Нічна копія бази і файлів (запис 133): щоночі нова замінює стару */
function BackupCard({ b, reload }: { b: Backup; reload: () => void }) {
  const waiting = !!b.running || !!b.requestedAt;
  const active = useActive();
  useEffect(() => { if (!waiting || !active) return; const t = setInterval(reload, 5000); return () => clearInterval(t); }, [waiting, active, reload]);
  return (
    <IntCard title="Нічна копія" state={b.failedAt ? "Помилка" : b.okAt ? dateTime(b.okAt) : "Копії ще немає"} ok={!!b.okAt && !b.failedAt}>
      {b.failedAt && <div className="int-row"><div className="label">{dateTime(b.failedAt)}</div><div className="int-main error-text" style={{ margin: 0 }}>{b.error}</div></div>}
      <div className="int-row">
        <div className="label">Остання копія</div>
        <div className="int-main small">{b.okAt ? `${dateTime(b.okAt)} · угод ${num(b.deals)}, повідомлень ${num(b.messages)} · база ${size(b.dbBytes)}, файли ${size(b.filesBytes)}` : "—"}</div>
        <button className="btn btn-sm" disabled={waiting} onClick={async () => { try { await api("/api/admin/backup", { method: "POST", body: {} }); toast("Копія буде готова за кілька хвилин"); reload(); } catch (e) { toast((e as ApiError).message, true); } }}>{waiting ? "Роблю копію…" : "Зробити зараз"}</button>
        {b.canDownload && b.okAt && <a className="btn btn-sm btn-ghost" href="/api/admin/backup" download>Завантажити базу</a>}
      </div>
    </IntCard>
  );
}

function KeyRow({ k, onSaved, placeholder }: { k: Key; onSaved: () => void; placeholder: string }) {
  const [v, setV] = useState("");
  const [busy, setBusy] = useState(false);
  async function save(value: string | null) {
    setBusy(true);
    try { await api("/api/admin/integrations", { body: { key: k.key, value } }); setV(""); toast(value ? "Збережено" : "Видалено"); onSaved(); }
    catch (e) { toast((e as ApiError).message, true); }
    setBusy(false);
  }
  return (
    <div className="int-row">
      <div className="label">{k.label}</div>
      <div className="int-main">
        <input className="input" type={k.key === "UNIPILE_DSN" ? "text" : "password"} autoComplete="off" value={v} onChange={(e) => setV(e.target.value)}
          placeholder={k.preview ? `Задано: ${k.preview}${k.source === "env" ? " (з налаштувань сервера)" : ""}` : placeholder} />
        <button className="btn btn-primary" disabled={busy || !v.trim()} onClick={() => save(v.trim())}>Зберегти</button>
        {k.source === "db" && <button className="btn btn-ghost" disabled={busy} onClick={async () => { if (await askConfirm({ title: "Видалити ключ?", ok: "Видалити", danger: true })) save(null); }}>Видалити</button>}
      </div>
    </div>
  );
}

function CopyRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="int-row">
      <div className="label">{label}</div>
      <div className="int-main">
        <code className="int-code">{value}</code>
        <button className="btn btn-sm" onClick={() => copy(value)}>Копіювати</button>
      </div>
    </div>
  );
}

/** Секрет вебхука: копіювати (якщо сервіс просить його окремо) і створити новий */
function SecretRow({ k, onDone, hidden }: { k: Key; onDone: () => void; hidden?: boolean }) {
  async function go() {
    if (!(await askConfirm({ title: "Створити новий секрет?", text: "Старий одразу перестане працювати, нову адресу або секрет треба буде вставити в сервісі.", ok: "Створити", danger: true }))) return;
    try { await api("/api/admin/integrations", { body: { key: k.key, regenerate: true } }); toast("Новий секрет створено"); onDone(); }
    catch (e) { toast((e as ApiError).message, true); }
  }
  return (
    <div className="int-row">
      <div className="label">Секрет</div>
      <div className="int-main">
        {hidden ? <span className="small muted" style={{ flex: 1 }}>В адресі вище</span> : <>
          <code className="int-code">{k.preview ?? ""}</code>
          <button className="btn btn-sm" onClick={() => copy(k.preview ?? "")}>Копіювати</button>
        </>}
        <button className="btn btn-ghost btn-sm" onClick={go}>Новий секрет</button>
      </div>
    </div>
  );
}

function RunButton({ label, busyLabel, run }: { label: string; busyLabel: string; run: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  return (
    <button className="btn btn-sm" disabled={busy} onClick={async () => {
      setBusy(true);
      try { await run(); } catch (e) { toast((e as ApiError).message, true); }
      setBusy(false);
    }}>{busy ? busyLabel : label}</button>
  );
}

/** Завантаження всієї минулої переписки акаунта (запис 40) і прогрес */
function HistorySync({ a, sync, onDone }: { a: Account; sync: Sync; onDone: () => void }) {
  if (a.provider !== "unipile" && a.provider !== "zernio") return null;
  const job = sync.jobs.find((j) => j.channelAccountId === a.id);
  const c = sync.counts.find((x) => x.id === a.id);
  const active = job && (job.status === "queued" || job.status === "running");
  async function start() {
    const text = a.provider === "unipile"
      ? "CRM пройде всі чати акаунта. Угоди зʼявляться лише для розмов за останні 14 днів."
      : "CRM завантажить до 500 останніх повідомлень кожної розмови. Угоди зʼявляться лише для розмов за останні 14 днів.";
    if (!(await askConfirm({ title: "Завантажити всю історію?", text, ok: "Завантажити" }))) return;
    try { await action({ action: "sync", accountId: a.id }); toast("Завантаження почалось - прогрес видно тут"); onDone(); }
    catch (e) { toast((e as ApiError).message, true); }
  }
  return (
    <div className="small int-sync">
      <span className="muted">
        {c ? `Розмов ${num(c.total)}, завантажено ${num(c.synced)}` : "Розмов ще немає"}
        {job ? ` · ${active ? `іде пошук чатів, знайдено ${num(job.chatsFound)}` : job.status === "failed" ? `помилка: ${job.error ?? ""}` : `оновлено ${job.finishedAt ? dateTime(job.finishedAt) : ""}`}` : ""}
      </span>
      {!active && <button className="btn btn-ghost btn-xs" onClick={start}>Завантажити всю історію</button>}
      {active && <button className="btn btn-ghost btn-xs" onClick={onDone}>Оновити прогрес</button>}
    </div>
  );
}

function AccountRow({ a, sync, onSaved }: { a: Account; sync: Sync; onSaved: () => void }) {
  const [name, setName] = useState(a.name);
  const users = useRef0<UserLite[]>("/api/users");
  async function save(patch: { name?: string; isActive?: boolean; ownerUserId?: string | null }) {
    try { await api(`/api/channels/${a.id}`, { method: "PATCH", body: patch }); toast("Збережено"); onSaved(); }
    catch (e) { toast((e as ApiError).message, true); }
  }
  return (
    <>
    <div className="int-row">
      <span style={{ width: 110, flexShrink: 0 }}><PlatformPill platform={a.platform} /></span>
      <input className="input sm" style={{ flex: 1 }} aria-label="Назва акаунта" value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name !== a.name && save({ name: name.trim() })} />
      {a.platform === "telegram" && (
        <select className="select sm" style={{ width: 200 }} aria-label="Власник акаунта" value={a.ownerUserId ?? ""} onChange={(e) => save({ ownerUserId: e.target.value || null })}>
          <option value="">Власник: не вказано</option>
          {users?.map((u) => <option key={u.id} value={u.id}>Власник: {u.fullName}</option>)}
        </select>
      )}
      <span className="small muted" style={{ width: 170 }}>{a.lastEventAt ? `остання подія ${dateTime(a.lastEventAt)}` : "подій ще не було"}</span>
      <label className="check-line">
        <input type="checkbox" checked={a.isActive} onChange={(e) => save({ isActive: e.target.checked })} /> активний
      </label>
    </div>
    <HistorySync a={a} sync={sync} onDone={onSaved} />
    </>
  );
}

type ArchiveJob = { id: string; channelAccountId: string; status: "queued" | "running" | "done" | "failed"; fileName: string | null; total: number; done: number; messages: number; matched: number; error: string | null; createdAt: string };

/** Архів переписок Instagram (запис 42): файл готує скрипт пакування з «Завантажити інформацію» */
function ArchiveImport({ accounts }: { accounts: Account[] }) {
  const { data: jobs, reload } = useData<ArchiveJob[]>("/api/admin/import/instagram");
  const [accountId, setAccountId] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const running = (jobs ?? []).some((j) => j.status === "queued" || j.status === "running");
  const active = useActive();
  useEffect(() => { if (!running || !active) return; const t = setInterval(reload, 5000); return () => clearInterval(t); }, [running, active, reload]);
  async function upload() {
    if (!file || !accountId) return;
    setBusy(true);
    try {
      const fd = new FormData(); fd.set("file", file); fd.set("accountId", accountId);
      const res = await fetch("/api/admin/import/instagram", { method: "POST", body: fd });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.message ?? "Помилка завантаження");
      toast(`Архів прийнято: розмов ${j.threads}. Імпорт іде у фоні`);
      setFile(null); reload();
    } catch (e) { toast((e as Error).message, true); } finally { setBusy(false); }
  }
  const name = (id: string) => accounts.find((a) => a.id === id)?.name ?? "акаунт";
  return (
    <IntCard title="Архів переписок Instagram" state={running ? "Імпортується" : undefined}>
      {accounts.length === 0 ? <div className="small muted">Акаунтів Instagram ще немає</div> : (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <select className="select" value={accountId} onChange={(e) => setAccountId(e.target.value)} style={{ maxWidth: 260 }}>
            <option value="">Акаунт, з якого архів…</option>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <FilePick accept=".gz,.json,application/gzip,application/json" file={file} onPick={setFile} />
          <button className="btn btn-primary" disabled={!file || !accountId || busy} onClick={upload}>{busy ? "Завантажую…" : "Завантажити архів"}</button>
        </div>
      )}
      {(jobs ?? []).map((j) => (
        <div key={j.id} className="small" style={{ marginTop: 8 }}>
          {name(j.channelAccountId)} · {j.status === "done" ? "готово" : j.status === "failed" ? `помилка: ${j.error ?? ""}` : "імпортується"} · розмов {num(j.done)} з {num(j.total)} · повідомлень {num(j.messages)} · відомих клієнтів {num(j.matched)} · {dateTime(j.createdAt)}
        </div>
      ))}
    </IntCard>
  );
}

/** Таблиця «Бронювання та оплати» (записи 53-54): виїзди, клієнти, броні, оплати */
type SheetLink = { link: string | null; checkedAt: string | null; importedAt: string | null; error: string | null };

/** Посилання на Google Таблицю (запис 151): CRM забирає її щогодини і за «Оновити дані» */
function SheetLinkRow({ sheet, onDone }: { sheet: SheetLink; onDone: () => void }) {
  const [v, setV] = useState("");
  const [busy, setBusy] = useState(false);
  async function save(link: string | null) {
    setBusy(true);
    try { await api("/api/admin/import/bookings/link", { body: { link } }); toast(link ? "Таблицю підключено" : "Посилання прибрано"); setV(""); }
    catch (e) { toast((e as ApiError).message, true); }
    setBusy(false); onDone();
  }
  return (
    <div className="int-row">
      <div className="label">Google Таблиця</div>
      <div className="int-main">
        {sheet.link && !v && <a href={sheet.link} target="_blank" rel="noreferrer" className="link-btn" style={{ width: "auto" }}>Відкрити таблицю</a>}
        {sheet.link && !v && <span className={`small ${sheet.error ? "error-text" : "muted"}`} style={{ margin: 0 }}>{sheet.error ?? (sheet.checkedAt ? `перевірено ${dateTime(sheet.checkedAt)}, зміни від ${dateTime(sheet.importedAt)}` : "")}</span>}
        <input className="input" value={v} onChange={(e) => setV(e.target.value)} placeholder={sheet.link ? "Замінити посилання" : "https://docs.google.com/spreadsheets/…"} aria-label="Посилання на Google Таблицю" />
        <button className="btn btn-sm btn-primary" disabled={busy || !v.trim()} onClick={() => save(v.trim())}>{busy ? "Завантажую…" : "Підключити"}</button>
        {sheet.link && !v && <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => save(null)}>Відключити</button>}
      </div>
    </div>
  );
}

function BookingSheetImport({ last, sheet, onDone }: { last: Data["bookingSheet"]; sheet: SheetLink; onDone: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<{ departures: number; departuresRemoved: number; clients: number; bookings: number; cancelled: number; payments: number; deals: number; skipped: number; linked?: number; mismatches?: number; matchedFromCrm?: number } | null>(null);
  const { data: mism, reload: reloadMism } = useData<Mismatch[]>("/api/bookings/mismatches");
  const [showMism, setShowMism] = useState(false);
  const tabs = useTabs();
  async function upload() {
    if (!file) return;
    setBusy(true);
    try {
      const fd = new FormData(); fd.set("file", file);
      const r = await fetch("/api/admin/import/bookings", { method: "POST", body: fd });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.message ?? "Помилка завантаження");
      setRes(j); toast("Таблицю завантажено"); setFile(null); reloadMism(); onDone();
    } catch (e) { toast((e as Error).message, true); } finally { setBusy(false); }
  }
  return (
    <IntCard title="Таблиця бронювань і оплат" state={[last ? `${dateTime(last.at)} · броней ${num(last.bookings)}` : "", mism?.length ? `розбіжностей ${mism.length}` : ""].filter(Boolean).join(" · ") || undefined}>
      <SheetLinkRow sheet={sheet} onDone={() => { reloadMism(); onDone(); }} />
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <FilePick accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" file={file} onPick={setFile} label="Обрати файл .xlsx" />
        <button className="btn btn-primary" disabled={!file || busy} onClick={upload}>{busy ? "Завантажую…" : "Завантажити .xlsx"}</button>
      </div>
      {res && <div className="small" style={{ marginTop: 8 }}>Виїздів {res.departures}{res.departuresRemoved ? ` (прибрано старих ${res.departuresRemoved})` : ""} · клієнтів {res.clients} · броней {res.bookings}{res.cancelled ? `, з них відмін ${res.cancelled}` : ""} · оплат {res.payments} · нових угод {res.deals}{res.skipped ? ` · пропущено рядків ${res.skipped}` : ""}{res.linked ? ` · звʼязано з переписками ${res.linked}` : ""}{res.matchedFromCrm ? ` · зіставлено з бронями з CRM ${res.matchedFromCrm}` : ""}</div>}
      {mism && mism.length > 0 && (
        <div className="mismatch-box">
          <button className="btn btn-sm btn-ghost" onClick={() => setShowMism(!showMism)}>
            <span className="zone-dot mismatch-dot" /> Розбіжності CRM і таблиці: {mism.length} {showMism ? "▴" : "▾"}
          </button>
          {showMism && mism.map((m) => (
            <div key={m.id} className="small mismatch-row" onClick={() => tabs.open(m.clientId, m.clientName, m.dealId ? { deal: m.dealId } : undefined)}>
              <b>{m.clientName}</b><span className="muted">{m.departureTitle ?? "без виїзду"}{m.contractNo ? ` · №${m.contractNo}` : ""}</span><span style={{ flex: 1 }}>{m.mismatch}</span>
            </div>
          ))}
        </div>
      )}
    </IntCard>
  );
}

type Mismatch = { id: string; mismatch: string; contractNo: string | null; dealId: string | null; clientId: string; clientName: string; departureTitle: string | null };

/** Kommo (записи 69, 70, 76): адреса акаунта і довгостроковий токен вводяться тут; завантажується лише «Головна воронка» */
type KommoPeople = { contacts: number; contacts_in_crm: number; messages_from: string | null; chats_linked: number; texts_loaded: number; stage: "waiting" | "messages" | "people" | "ready"; historyDenied: boolean; error: string | null; lastSync: string | null };

function KommoCard({ data, k, reload }: { data: Data; k: (n: string) => Key; reload: () => void }) {
  const j = data.kommo;
  const people = data.kommoPeople;
  const running = j && (j.status === "queued" || j.status === "running");
  const active = useActive();
  useEffect(() => {
    if (!running || !active) return;
    const t = setInterval(reload, 5000);
    return () => clearInterval(t);
  }, [running, active, reload]);
  return (
    <IntCard title="Kommo" state={k("KOMMO_TOKEN").source ? (running ? "Завантажується" : "Підключено") : "Немає ключа"} ok={!!k("KOMMO_TOKEN").source}>
      <KeyRow k={k("KOMMO_DOMAIN")} onSaved={reload} placeholder="ivantour.kommo.com" />
      <KeyRow k={k("KOMMO_TOKEN")} onSaved={reload} placeholder="Довгостроковий токен Kommo" />
      <div className="int-row">
        <div className="label">Угоди «Головної воронки»</div>
        <div style={{ flex: 1 }} className="small">
          {!j ? "Ще не запускали." : (
            <>
              {j.status === "failed" ? <span style={{ color: "var(--error)" }}>Помилка: {j.error}</span> : running ? "Іде завантаження…" : `Готово ${j.finishedAt ? dateTime(j.finishedAt) : ""}.`}
              <div>Угод {num(j.leads)} · контактів {num(j.contacts)} · нових клієнтів {num(j.clientsCreated)} · знайдено існуючих {num(j.clientsLinked)} · угод у CRM {num(j.deals)}</div>
            </>
          )}
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <RunButton label="Перевірити" busyLabel="Перевіряю…" run={async () => { const r = await action({ action: "kommo_check" }); toast(`Підключено: «${r.pipeline}», етапів ${r.stages}`); }} />
          <RunButton label={running ? "Іде…" : "Завантажити"} busyLabel="Запускаю…" run={async () => { await action({ action: "kommo_import" }); toast("Завантаження з Kommo запущено"); reload(); }} />
        </div>
      </div>
      {people && k("KOMMO_TOKEN").source && (
        <div className="int-row">
          <div className="label">Люди й чати всіх воронок</div>
          <div className="int-main small">
            {people.error ? <div style={{ color: "var(--error)" }}>Помилка: {people.error}</div>
              : <div>{people.stage === "ready" ? `Оновлено ${people.lastSync ? dateTime(people.lastSync) : ""}` : people.stage === "people" ? "Завантажую людей" : `Читаю чати${people.messages_from ? `, дійшли до ${new Date(people.messages_from).toLocaleDateString("uk-UA")}` : ""}`}</div>}
            <div>Людей {num(people.contacts)}, у CRM {num(people.contacts_in_crm)} · звʼязано чатів {num(people.chats_linked)} · догружено повідомлень {num(people.texts_loaded)}</div>
            {people.historyDenied && <div style={{ color: "var(--error)" }}>Токен не має доступу до історії чатів</div>}
          </div>
        </div>
      )}
      <div className="int-row">
        <div className="label">Звʼязати картки</div>
        <div className="int-main small muted">За телефоном і нікнеймами, саме раз на 10 хвилин</div>
        <RunButton label="Звʼязати зараз" busyLabel="Звʼязую…" run={async () => { const r = await action({ action: "autolink" }); toast(`Звʼязано карток: ${r.merged ?? 0}`); reload(); }} />
      </div>
    </IntCard>
  );
}
