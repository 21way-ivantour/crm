"use client";
import { useEffect, useState } from "react";
import { api, ApiError } from "./api";
import { askConfirm, askText, Empty, PlatformPill, toast } from "./components";
import { dateTime } from "./format";
import { GuidesCard } from "./GuidesCard";
import { useTabs } from "./Shell";
import type { UserLite } from "./types";
import { useData, useRef0 } from "./useData";

type Key = { key: string; label: string; kind: "api" | "webhook"; source: "db" | "env" | null; preview: string | null };
type Account = { id: string; provider: string; platform: string; externalId: string; name: string; isActive: boolean; lastEventAt: string | null; ownerUserId?: string | null };
type Job = { id: string; channelAccountId: string; status: "queued" | "running" | "done" | "failed"; chatsFound: number; error: string | null; createdAt: string; finishedAt: string | null };
type Sync = { jobs: Job[]; counts: { id: string; total: number; synced: number }[] };
type KommoJob = { id: string; status: "queued" | "running" | "done" | "failed"; total: number; leads: number; contacts: number; clientsCreated: number; clientsLinked: number; deals: number; error: string | null; createdAt: string; finishedAt: string | null };
type Data = { kommo?: KommoJob | null; keys: Key[]; webhooks: Record<"zernio" | "unipile" | "chatplace" | "tilda" | "mcp", string>; accounts: Account[]; sync: Sync; ads?: { total: number; active: number; synced: string | null }; previews?: { count: number; bytes: number } };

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

  return (
    <div className="page" style={{ maxWidth: 980 }}>
      <div className="page-head"><h1>Інтеграції</h1></div>
      <p className="muted" style={{ marginBottom: 20 }}>Ключі зберігаються в базі зашифрованими і більше не показуються повністю. Секрети вебхуків створено автоматично.</p>

      <div className="card">
        <h3>Zernio · Instagram, Facebook, WhatsApp</h3>
        <KeyRow k={k("ZERNIO_API_KEY")} onSaved={reload} placeholder="Ключ API з кабінету Zernio" />
        <CopyRow label="Адреса вебхука" value={data.webhooks.zernio} />
        <CopyRow label="Секрет вебхука" value={k("ZERNIO_WEBHOOK_SECRET").preview ?? ""} />
        <CopyRow label="Події" value={ZERNIO_EVENTS} />
        <Regenerate k={k("ZERNIO_WEBHOOK_SECRET")} onDone={reload} />
        <div className="int-row">
          <div className="label" style={{ margin: 0 }}>Рекламний кабінет</div>
          <div style={{ flex: 1 }} className="small">
            {data.ads?.total ? `Оголошень: ${data.ads.total}, активних: ${data.ads.active}. Оновлено ${data.ads.synced ? dateTime(data.ads.synced) : "-"}` : "Оголошень ще немає - підключіть рекламний кабінет у Zernio."}
            <div className="muted">Оновлюється сам раз на 30 хвилин. Потрібен, щоб клієнт, який переслав рекламний пост у директ, рахувався з реклами.</div>
          </div>
          <UnipileButton label="Оновити зараз" busyLabel="Оновлюю…" run={async () => { const r = await action({ action: "ads_sync" }); toast(`Оголошень отримано: ${r.ads ?? 0}`); reload(); }} />
        </div>
      </div>

      <div className="card">
        <h3>Unipile · Telegram (версія API 2)</h3>
        <KeyRow k={k("UNIPILE_API_KEY")} onSaved={reload} placeholder="Ключ API з кабінету Unipile (розділ API Keys)" />
        <div className="int-row">
          <div className="label" style={{ margin: 0 }}>Вебхук</div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", flex: 1 }}>
            <UnipileButton label="Підключити вебхук автоматично" busyLabel="Підключаю…" run={async () => { await action({ action: "unipile_webhook" }); toast("Вебхук у Unipile створено, секрет збережено"); reload(); }} />
            <UnipileButton label="Знайти Telegram-акаунти" busyLabel="Шукаю…" run={async () => { const r = await action({ action: "unipile_accounts" }); toast(`Знайдено акаунтів: ${r.found ?? 0}, нових: ${r.added ?? 0}`); reload(); }} />
          </div>
        </div>
        <div className="small muted" style={{ margin: "4px 0 8px" }}>Якщо вебхук створюєте вручну в кабінеті Unipile - адреса і події нижче, а секрет з кабінету вставте в поле «секрет вебхука».</div>
        <CopyRow label="Адреса вебхука" value={data.webhooks.unipile} />
        <CopyRow label="Події" value={UNIPILE_EVENTS} />
        <KeyRow k={k("UNIPILE_WEBHOOK_SECRET")} onSaved={reload} placeholder="Секрет вебхука з кабінету Unipile" />
      </div>

      <KommoCard data={data} k={k} reload={reload} />

      <ArchiveImport accounts={data.accounts.filter((a) => a.platform === "instagram")} />
      <BookingSheetImport />

      <div className="card">
        <h3>ChatPlace · підписки</h3>
        <CopyRow label="Адреса (POST)" value={data.webhooks.chatplace} />
        {igAccounts.length === 0
          ? <div className="small muted" style={{ marginTop: 8 }}>Тіло запиту зʼявиться тут після першого повідомлення з Instagram через Zernio.</div>
          : igAccounts.map((a) => (
            <CopyRow key={a.id} label={`Тіло для ${a.name}`} value={JSON.stringify({ event: "subscription", subscriber_id: "{{id}}", username: "{{username}}", name: "{{name}}", account: a.externalId, trigger: "ТУР" })} />
          ))}
        <Regenerate k={k("CHATPLACE_WEBHOOK_SECRET")} onDone={reload} />
      </div>

      <GuidesCard accounts={data.accounts} />

      <div className="card">
        <h3>Сайт на Tilda · заявки</h3>
        <CopyRow label="Адреса вебхука" value={data.webhooks.tilda} />
        <div className="small muted" style={{ marginTop: 8 }}>Приховане поле форми <code>direction</code> одразу визначає напрямок туру.</div>
        <Regenerate k={k("TILDA_WEBHOOK_SECRET")} onDone={reload} />
      </div>

      <div className="card">
        <h3>Коннектор для Claude</h3>
        <div className="small muted" style={{ margin: "4px 0 8px" }}>
          Claude у чаті бачить CRM наживо: угоди, етапи, виїзди, маркетинг і всю переписку. Лише читання - змінити щось у CRM через коннектор не можна.
          Додати: claude.ai → Налаштування → Коннектори → «Додати власний коннектор» → назва «CRM 21WAY» і адреса нижче. Адреса містить ключ - нікому її не пересилайте.
        </div>
        <CopyRow label="Адреса коннектора" value={data.webhooks.mcp} />
        <Regenerate k={k("MCP_TOKEN")} onDone={reload} />
      </div>

      {data.previews && (
        <div className="card">
          <h3>Превʼю постів і історій</h3>
          <div className="small muted" style={{ marginTop: 4 }}>
            Маленькі копії картинок, бо Instagram видаляє історії за добу: збережено {data.previews.count}, займають {(data.previews.bytes / 1024 / 1024).toFixed(1)} МБ.
          </div>
        </div>
      )}

      <div className="card">
        <h3 style={{ marginBottom: 8 }}>Підключені акаунти</h3>
        <div className="small muted" style={{ marginBottom: 8 }}>Зʼявляються самі: Instagram, Facebook і WhatsApp - після першої події, Telegram - протягом 10 хвилин після введення ключа Unipile. Уся минула переписка кожного акаунта завантажується автоматично. Назву можна змінити - її бачать менеджери в чатах.</div>
        {data.accounts.length === 0 ? <div className="small muted">Поки жодного</div> : data.accounts.map((a) => <AccountRow key={a.id} a={a} sync={data.sync} onSaved={reload} />)}
      </div>
    </div>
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
      <div className="label" style={{ margin: 0 }}>{k.label}</div>
      <div style={{ display: "flex", gap: 8, flex: 1 }}>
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
      <div className="label" style={{ margin: 0 }}>{label}</div>
      <div style={{ display: "flex", gap: 8, flex: 1, minWidth: 0 }}>
        <code className="int-code">{value}</code>
        <button className="btn btn-sm" onClick={() => copy(value)}>Копіювати</button>
      </div>
    </div>
  );
}

function Regenerate({ k, onDone }: { k: Key; onDone: () => void }) {
  async function go() {
    if (!(await askConfirm({ title: "Створити новий секрет?", text: "Старий перестане працювати - новий треба буде вставити в налаштування вебхука в сервісі.", ok: "Створити" }))) return;
    try { await api("/api/admin/integrations", { body: { key: k.key, regenerate: true } }); toast("Новий секрет створено"); onDone(); }
    catch (e) { toast((e as ApiError).message, true); }
  }
  return <button className="btn btn-ghost btn-sm" style={{ marginTop: 8 }} onClick={go}>Створити новий секрет</button>;
}

function UnipileButton({ label, busyLabel, run }: { label: string; busyLabel: string; run: () => Promise<void> }) {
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
      ? "CRM пройде всі чати цього Telegram-акаунта і завантажить переписку (у групах - останні 1000 повідомлень). Угоди створюються лише для свіжих розмов (за 14 днів) і лише для тих, у кого ще не було угод. Файли не зберігаються."
      : "CRM пройде всі розмови акаунта і завантажить до 500 останніх повідомлень у кожній (більше Instagram не віддає). Угоди створюються лише для свіжих розмов (за 14 днів). Файли не зберігаються.";
    if (!(await askConfirm({ title: "Завантажити всю історію?", text, ok: "Завантажити" }))) return;
    try { await action({ action: "sync", accountId: a.id }); toast("Завантаження почалось - прогрес видно тут"); onDone(); }
    catch (e) { toast((e as ApiError).message, true); }
  }
  return (
    <div className="small" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", margin: "2px 0 10px 4px" }}>
      <span className="muted">
        {c ? `Розмов: ${c.total}, переписку догружено: ${c.synced}` : "Розмов ще немає"}
        {job ? ` · ${active ? `іде пошук чатів (знайдено ${job.chatsFound})` : job.status === "failed" ? `помилка: ${job.error ?? ""}` : `список чатів пройдено ${job.finishedAt ? dateTime(job.finishedAt) : ""}`}` : ""}
      </span>
      {!active && <button className="btn btn-ghost btn-sm" onClick={start}>Завантажити всю історію</button>}
      {active && <button className="btn btn-ghost btn-sm" onClick={onDone}>Оновити прогрес</button>}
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
    <div className="int-row" style={{ alignItems: "center" }}>
      <PlatformPill platform={a.platform} />
      <input className="input" style={{ flex: 1 }} value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name !== a.name && save({ name: name.trim() })} />
      {a.platform === "telegram" && (
        <select className="select" style={{ width: 200 }} value={a.ownerUserId ?? ""} onChange={(e) => save({ ownerUserId: e.target.value || null })} title="Чий це особистий акаунт: повідомлення, написані з телефону, підписуються цим менеджером">
          <option value="">Власник: не вказано</option>
          {users?.map((u) => <option key={u.id} value={u.id}>Власник: {u.fullName}</option>)}
        </select>
      )}
      <span className="small muted" style={{ width: 170 }}>{a.lastEventAt ? `остання подія ${dateTime(a.lastEventAt)}` : "подій ще не було"}</span>
      <label className="small" style={{ display: "flex", gap: 6, alignItems: "center" }}>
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
  useEffect(() => { if (!running) return; const t = setInterval(reload, 5000); return () => clearInterval(t); }, [running, reload]);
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
    <div className="card">
      <h3>Архів переписок Instagram</h3>
      <div className="small muted" style={{ marginBottom: 10 }}>Файл «… переписки для CRM.json.gz» з архіву «Завантажити інформацію». Завантажуються всі розмови й повідомлення; фото й відео не зберігаються. Повторне завантаження того самого архіву дублів не створює.</div>
      {accounts.length === 0 ? <div className="small muted">Акаунт Instagram зʼявиться після першого повідомлення через Zernio.</div> : (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <select className="input" value={accountId} onChange={(e) => setAccountId(e.target.value)} style={{ maxWidth: 260 }}>
            <option value="">Акаунт, з якого архів…</option>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <input type="file" accept=".gz,.json,application/gzip,application/json" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          <button className="btn btn-primary" disabled={!file || !accountId || busy} onClick={upload}>{busy ? "Завантажую…" : "Завантажити архів"}</button>
        </div>
      )}
      {(jobs ?? []).map((j) => (
        <div key={j.id} className="small" style={{ marginTop: 8 }}>
          {name(j.channelAccountId)} · {j.status === "done" ? "готово" : j.status === "failed" ? `помилка: ${j.error ?? ""}` : "імпортується"} · розмов {j.done} з {j.total} · повідомлень {j.messages} · знайдено вже відомих клієнтів {j.matched} · {dateTime(j.createdAt)}
        </div>
      ))}
    </div>
  );
}

/** Таблиця «Бронювання та оплати» (записи 53-54): виїзди, клієнти, броні, оплати */
function BookingSheetImport() {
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
      setRes(j); toast("Таблицю завантажено"); setFile(null); reloadMism();
    } catch (e) { toast((e as Error).message, true); } finally { setBusy(false); }
  }
  return (
    <div className="card">
      <h3>Таблиця бронювань і оплат</h3>
      <div className="small muted" style={{ marginBottom: 10 }}>У Google Таблиці: Файл → Завантажити → Microsoft Excel (.xlsx), потім виберіть файл тут. Беруться аркуші «Тури», «Бронювання», «Клієнти»; оплати - з історії оплат кожної броні. Повторне завантаження оновлює дані без дублів: виїзд - за датою і напрямком, бронь - за «Код запису», а бронь, заведена в CRM, - за людиною і виїздом. Виїзди, яких немає в таблиці, прибираються. Таблиця головніша: розбіжності з CRM підсвічуються.</div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        <button className="btn btn-primary" disabled={!file || busy} onClick={upload}>{busy ? "Завантажую…" : "Завантажити таблицю"}</button>
      </div>
      {res && <div className="small" style={{ marginTop: 8 }}>Виїздів {res.departures}{res.departuresRemoved ? ` (прибрано старих ${res.departuresRemoved})` : ""} · клієнтів {res.clients} · броней {res.bookings}{res.cancelled ? `, з них відмін ${res.cancelled}` : ""} · оплат {res.payments} · нових угод {res.deals}{res.skipped ? ` · пропущено рядків ${res.skipped}` : ""}{res.linked ? ` · звʼязано з переписками ${res.linked}` : ""}{res.matchedFromCrm ? ` · зіставлено з бронями з CRM ${res.matchedFromCrm}` : ""}</div>}
      {mism && mism.length > 0 && (
        <div className="mismatch-box">
          <button className="btn btn-sm btn-ghost" style={{ paddingLeft: 0 }} onClick={() => setShowMism(!showMism)}>
            <span className="zone-dot mismatch-dot" /> Розбіжності CRM і таблиці: {mism.length} {showMism ? "▴" : "▾"}
          </button>
          <div className="small muted">Таблиця головніша: при завантаженні її дані перезаписують CRM. Оплати й броні, яких у таблиці немає, лишаються і підсвічуються.</div>
          {showMism && mism.map((m) => (
            <div key={m.id} className="small mismatch-row clickable" onClick={() => tabs.open(m.clientId, m.clientName, m.dealId ? { deal: m.dealId } : undefined)}>
              <b>{m.clientName}</b><span className="muted">{m.departureTitle ?? "без виїзду"}{m.contractNo ? ` · №${m.contractNo}` : ""}</span><span style={{ flex: 1 }}>{m.mismatch}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

type Mismatch = { id: string; mismatch: string; contractNo: string | null; dealId: string | null; clientId: string; clientName: string; departureTitle: string | null };

/** Kommo (записи 69, 70, 76): адреса акаунта і довгостроковий токен вводяться тут; завантажується лише «Головна воронка» */
function KommoCard({ data, k, reload }: { data: Data; k: (n: string) => Key; reload: () => void }) {
  const j = data.kommo;
  const running = j && (j.status === "queued" || j.status === "running");
  useEffect(() => {
    if (!running) return;
    const t = setInterval(reload, 5000);
    return () => clearInterval(t);
  }, [running, reload]);
  return (
    <div className="card">
      <h3>Kommo · ретро-дані («Головна воронка»)</h3>
      <KeyRow k={k("KOMMO_DOMAIN")} onSaved={reload} placeholder="ivantour.kommo.com" />
      <KeyRow k={k("KOMMO_TOKEN")} onSaved={reload} placeholder="Довгостроковий токен (Налаштування → Інтеграції → ваша інтеграція → Ключі та доступи)" />
      <div className="int-row">
        <div className="label" style={{ margin: 0 }}>Завантаження</div>
        <div style={{ flex: 1 }} className="small">
          {!j ? "Ще не запускали." : (
            <>
              {j.status === "failed" ? <span style={{ color: "#dc2626" }}>Помилка: {j.error}</span> : running ? "Іде завантаження…" : `Готово ${j.finishedAt ? dateTime(j.finishedAt) : ""}.`}
              <div>Угод {j.leads} · контактів {j.contacts} · нових клієнтів {j.clientsCreated} · знайдено існуючих {j.clientsLinked} · угод у CRM {j.deals}</div>
            </>
          )}
          <div className="muted">Кожна угода Kommo стає угодою у «Продажах» з датою з Kommo, етап і «кваліфікований чи ні» зберігаються. Клієнта шукаємо за телефоном і ніками - так історія Kommo зʼєднується з переписками. Повторний запуск оновлює, без дублів.</div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <UnipileButton label="Перевірити" busyLabel="Перевіряю…" run={async () => { const r = await action({ action: "kommo_check" }); toast(`Підключено: «${r.pipeline}», етапів ${r.stages}`); }} />
          <UnipileButton label={running ? "Іде…" : "Завантажити"} busyLabel="Запускаю…" run={async () => { await action({ action: "kommo_import" }); toast("Завантаження з Kommo запущено"); reload(); }} />
        </div>
      </div>
      <div className="int-row">
        <div className="label" style={{ margin: 0 }}>Автозвʼязка</div>
        <div style={{ flex: 1 }} className="small muted">Звʼязує в одну картку людину з таблиці бронювань або Kommo і її переписку, якщо збігається телефон, нік Telegram або Instagram. Працює сама раз на 10 хвилин і після кожного завантаження таблиці; кожне склеювання можна скасувати в картці клієнта.</div>
        <UnipileButton label="Звʼязати зараз" busyLabel="Звʼязую…" run={async () => { const r = await action({ action: "autolink" }); toast(`Звʼязано карток: ${r.merged ?? 0}`); reload(); }} />
      </div>
    </div>
  );
}
