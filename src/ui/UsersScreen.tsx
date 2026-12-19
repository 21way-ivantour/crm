"use client";
import { useRef, useState } from "react";
import { api, ApiError } from "./api";
import { askConfirm, Avatar, Empty, Icon, Modal, toast } from "./components";
import { dateTime } from "./format";
import { ACTION, SCOPE, SECTION, SENSITIVE } from "./labels";
import { canDo, useMe } from "./Shell";
import type { UserLite } from "./types";
import { useData } from "./useData";

type Perms = { sections: Record<string, string[]>; scope: string; pipelines: "*" | string[]; channels: "*" | string[]; sensitive: Record<string, boolean>; extra?: Record<string, boolean> };
const EXTRA_LABEL: Record<string, string> = { pipelines_setup: "Налаштування воронок", task_templates: "Шаблони задач", exclude_contacts: "Позначати «Поза воронкою»" };
type Role = { id: string; code: string; name: string; permissions: Perms; isSystem: boolean; usersCount: number };
type RolesRef = { roles: Role[]; sections: string[]; actions: string[]; sensitive: string[] };
type User = {
  id: string; login: string; fullName: string; phone: string | null; telegram: string | null; isActive: boolean; lastLoginAt: string | null;
  roleCode: string; roleName: string; permissionsOverride: Partial<Perms> | null; lockedUntil: string | null; hasAvatar: boolean;
};
type Session = { createdAt: string; lastSeenAt: string | null; ip: string | null; userAgent: string | null; expiresAt: string };
type LoginEvent = { at: string; result: string; ip: string | null; userAgent: string | null };

const PASSWORD_RULE = "Щонайменше 12 символів: малі й великі літери та цифри";
const LOGIN_RESULT: Record<string, string> = {
  ok: "Вхід", logout: "Вихід", bad_password: "Невірний пароль", locked_now: "Невірний пароль - вхід заблоковано на 30 хв",
  locked: "Спроба під час блокування", blocked: "Спроба заблокованого користувача",
};
const avatarUrl = (id: string, has: boolean, v = "") => (has ? `/api/users/${id}/avatar${v ? `?v=${v}` : ""}` : null);

/** Пароль за правилом запису 116 (для кнопки «Згенерувати») */
function makePassword() {
  const lower = "abcdefghjkmnpqrstuvwxyz", upper = "ABCDEFGHJKMNPQRSTUVWXYZ", digits = "23456789", all = lower + upper + digits;
  const r = (s: string) => s[crypto.getRandomValues(new Uint32Array(1))[0]! % s.length]!;
  return Array.from({ length: 11 }, () => r(all)).join("") + r(lower) + r(upper) + r(digits);
}
const passwordOk = (p: string) => p.length >= 12 && /\d/.test(p) && /[a-zа-яіїєґ]/.test(p) && /[A-ZА-ЯІЇЄҐ]/.test(p);

/** Користувачі: вхід лише за логіном і паролем від адміністратора; права - роль-пресет + особливі галочки (запис 116) */
export function UsersScreen() {
  const me = useMe();
  const [tab, setTab] = useState<"users" | "roles">("users");
  const { data: users, reload } = useData<User[]>("/api/admin/users");
  const { data: ref, reload: reloadRoles } = useData<RolesRef>("/api/admin/roles");
  const [open, setOpen] = useState<User | null>(null);
  const [adding, setAdding] = useState(false);
  const [secret, setSecret] = useState<{ login: string; password: string } | null>(null);
  const [avatarV, setAvatarV] = useState(String(Date.now()));
  const canEdit = canDo(me, "users", "edit");

  return (
    <div className="page">
      <div className="page-head">
        <h1>Користувачі</h1>
        <div className="chips">
          <button className={`chip ${tab === "users" ? "active" : ""}`} onClick={() => setTab("users")}>Працівники</button>
          <button className={`chip ${tab === "roles" ? "active" : ""}`} onClick={() => setTab("roles")}>Ролі</button>
        </div>
        <div className="spacer" />
        {tab === "users" && canDo(me, "users", "create") && <button className="btn btn-primary" onClick={() => setAdding(true)}><Icon name="plus" size={18} /> Користувач</button>}
      </div>
      {tab === "roles" ? (ref ? <RolesTab refs={ref} canEdit={canEdit} onChanged={() => { reloadRoles(); reload(); }} /> : <div className="muted">Завантаження…</div>)
        : !users ? <div className="muted">Завантаження…</div> : users.length === 0 ? <Empty>Нікого немає</Empty> : (
        <table className="table">
          <thead><tr><th>Працівник</th><th>Логін</th><th>Роль</th><th>Останній вхід</th><th>Стан</th></tr></thead>
          <tbody>
            {users.map((u) => {
              const locked = u.lockedUntil && new Date(u.lockedUntil) > new Date();
              return (
                <tr key={u.id} className="clickable" onClick={() => setOpen(u)}>
                  <td><span style={{ display: "flex", gap: 10, alignItems: "center" }}><Avatar name={u.fullName} size="sm" src={avatarUrl(u.id, u.hasAvatar, avatarV)} /><b>{u.fullName}</b></span></td>
                  <td className="muted">{u.login}</td>
                  <td>{u.roleName}{u.permissionsOverride && <span className="pill" style={{ marginLeft: 8 }}>особливі права</span>}</td>
                  <td className="muted">{u.lastLoginAt ? dateTime(u.lastLoginAt) : "ще не входив"}</td>
                  <td>{!u.isActive ? <span className="pill sev-high">Заблокований</span> : locked ? <span className="pill sev-medium">Вхід призупинено</span> : <span className="pill">Активний</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {open && ref && <UserCard u={open} refs={ref} isSelf={open.id === me.id} avatarV={avatarV} onClose={() => setOpen(null)}
        onChanged={() => { reload(); setAvatarV(String(Date.now())); }} onSecret={(p) => setSecret({ login: open.login, password: p })} />}
      {adding && ref && <NewUserModal roles={ref.roles} onClose={() => setAdding(false)}
        onDone={(login, password) => { setAdding(false); reload(); reloadRoles(); if (password) setSecret({ login, password }); else toast("Працівника створено"); }} />}
      {secret && (
        <Modal title="Тимчасовий пароль" onClose={() => setSecret(null)} footer={<button className="btn btn-primary" onClick={() => setSecret(null)}>Я переписав</button>}>
          <p>Передайте працівнику окремо від логіна. Пароль показується лише зараз, при першому вході система попросить задати свій.</p>
          <dl className="kv" style={{ fontSize: 15, marginTop: 16 }}>
            <dt>Логін</dt><dd><b>{secret.login}</b></dd>
            <dt>Пароль</dt><dd><code style={{ fontSize: 16, userSelect: "all" }}>{secret.password}</code></dd>
          </dl>
        </Modal>
      )}
    </div>
  );
}

/** Поле пароля з кнопкою «Згенерувати» і підказкою правила */
function PasswordField({ value, onChange, label = "Пароль" }: { value: string; onChange: (v: string) => void; label?: string }) {
  const [show, setShow] = useState(false);
  const bad = value.length > 0 && !passwordOk(value);
  return (
    <div className="field">
      <label className="label">{label}</label>
      <div style={{ display: "flex", gap: 6 }}>
        <input className="input" type={show ? "text" : "password"} autoComplete="new-password" value={value} onChange={(e) => onChange(e.target.value)} style={{ flex: 1 }} />
        <button type="button" className="btn btn-sm" onClick={() => setShow(!show)}>{show ? "Сховати" : "Показати"}</button>
        <button type="button" className="btn btn-sm" onClick={() => { onChange(makePassword()); setShow(true); }}>Згенерувати</button>
      </div>
      <div className="small" style={{ marginTop: 4, color: bad ? "var(--error)" : "var(--muted)" }}>{PASSWORD_RULE}</div>
    </div>
  );
}

function NewUserModal({ roles, onClose, onDone }: { roles: Role[]; onClose: () => void; onDone: (login: string, password: string | null) => void }) {
  const [f, setF] = useState({ fullName: "", login: "", roleCode: roles.find((r) => r.code === "sales")?.code ?? roles[0]?.code ?? "", phone: "", telegram: "", password: "", mustChange: false });
  const [busy, setBusy] = useState(false);
  async function save() {
    if (f.fullName.trim().length < 2 || !f.login.trim()) return toast("Вкажіть імʼя і логін", true);
    if (f.password && !passwordOk(f.password)) return toast(`Пароль: ${PASSWORD_RULE.toLowerCase()}`, true);
    setBusy(true);
    try {
      const r = await api<{ login: string; temporaryPassword: string | null }>("/api/admin/users", {
        body: { fullName: f.fullName.trim(), login: f.login.trim(), roleCode: f.roleCode, phone: f.phone || undefined, telegram: f.telegram || undefined,
          password: f.password || undefined, mustChangePassword: f.password ? f.mustChange : undefined },
      });
      onDone(r.login, r.temporaryPassword);
    } catch (e) { toast((e as ApiError).message, true); setBusy(false); }
  }
  return (
    <Modal title="Новий працівник" onClose={onClose} footer={<><button className="btn btn-ghost" onClick={onClose}>Скасувати</button><button className="btn btn-primary" disabled={busy} onClick={save}>Створити</button></>}>
      <div className="field"><label className="label">Імʼя та прізвище</label><input className="input" autoFocus value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} /></div>
      <div className="grid-2" style={{ gap: 10 }}>
        <div className="field"><label className="label">Логін</label><input className="input" autoComplete="off" value={f.login} onChange={(e) => setF({ ...f, login: e.target.value.toLowerCase().replace(/\s/g, "") })} /></div>
        <div className="field"><label className="label">Роль</label>
          <select className="select" value={f.roleCode} onChange={(e) => setF({ ...f, roleCode: e.target.value })}>{roles.map((r) => <option key={r.code} value={r.code}>{r.name}</option>)}</select>
        </div>
      </div>
      <div className="grid-2" style={{ gap: 10 }}>
        <div className="field"><label className="label">Телефон</label><input className="input" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></div>
        <div className="field"><label className="label">Telegram</label><input className="input" value={f.telegram} onChange={(e) => setF({ ...f, telegram: e.target.value })} /></div>
      </div>
      <PasswordField value={f.password} onChange={(password) => setF({ ...f, password })} label="Пароль (якщо порожньо - система згенерує тимчасовий)" />
      {f.password && <label className="small" style={{ display: "flex", gap: 6, alignItems: "center" }}>
        <input type="checkbox" checked={f.mustChange} onChange={(e) => setF({ ...f, mustChange: e.target.checked })} /> попросити змінити пароль при першому вході</label>}
      <div className="small muted" style={{ marginTop: 10 }}>Аватарку можна додати в картці працівника після створення.</div>
    </Modal>
  );
}

/** Галочки прав: розділи × дії, які записи бачить, чутливі дані, окремі права. Спільне для ролі й особливих прав людини */
function PermEditor({ refs, value, onChange, disabled }: { refs: RolesRef; value: Perms; onChange: (p: Perms) => void; disabled?: boolean }) {
  function toggle(section: string, action: string) {
    const cur = new Set(value.sections[section] ?? []);
    if (cur.has(action)) cur.delete(action); else cur.add(action);
    onChange({ ...value, sections: { ...value.sections, [section]: refs.actions.filter((a) => cur.has(a)) } });
  }
  // Порядок: спершу щоденна робота, далі решта
  const order = ["deals", "chats", "clients", "tasks", "departures", "bookings", "payments", "documents", "analytics", "mailings", "automations", "settings", "users"];
  const sections = [...order.filter((s) => refs.sections.includes(s)), ...refs.sections.filter((s) => !order.includes(s))];
  return (
    <>
      <div className="checks">
        <div className="h" style={{ justifyContent: "flex-start" }}>Розділ</div>
        {refs.actions.map((a) => <div key={a} className="h">{ACTION[a] ?? a}</div>)}
        {sections.map((s) => (
          <Row key={s} label={s === "deals" ? "Угоди і воронки" : s === "chats" ? "Переписка (Створення - писати)" : SECTION[s] ?? s}>
            {refs.actions.map((a) => (
              <div key={a} className="c"><input type="checkbox" aria-label={`${SECTION[s] ?? s}: ${ACTION[a] ?? a}`} disabled={disabled} checked={value.sections[s]?.includes(a) ?? false} onChange={() => toggle(s, a)} /></div>
            ))}
          </Row>
        ))}
      </div>
      <div className="grid-2" style={{ marginTop: 16 }}>
        <div className="field"><label className="label">Які записи бачить</label>
          <select className="select" disabled={disabled} value={value.scope} onChange={(e) => onChange({ ...value, scope: e.target.value })}>
            {Object.entries(SCOPE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </div>
        <div className="field"><label className="label">Чутливі дані</label>
          <div className="chips">
            {refs.sensitive.map((k) => (
              <label key={k} className="small" style={{ display: "flex", gap: 6, alignItems: "center" }}>
                <input type="checkbox" disabled={disabled} checked={value.sensitive[k] === true} onChange={(e) => onChange({ ...value, sensitive: { ...value.sensitive, [k]: e.target.checked } })} />
                {SENSITIVE[k] ?? k}
              </label>
            ))}
          </div>
        </div>
      </div>
      <div className="field"><label className="label">Окремі права</label>
        <div className="chips">
          {Object.entries(EXTRA_LABEL).map(([k, v]) => (
            <label key={k} className="small" style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <input type="checkbox" disabled={disabled} checked={value.extra?.[k] === true} onChange={(e) => onChange({ ...value, extra: { ...(value.extra ?? {}), [k]: e.target.checked } })} />
              {v}
            </label>
          ))}
        </div>
        <div className="small muted" style={{ marginTop: 6 }}>Видалення угод - галочка «Видалення» в рядку «Угоди». Кластери - рядок «Клієнти» (Перегляд і Зміна).</div>
      </div>
    </>
  );
}

function UserCard({ u, refs, isSelf, avatarV, onClose, onChanged, onSecret }: { u: User; refs: RolesRef; isSelf: boolean; avatarV: string; onClose: () => void; onChanged: () => void; onSecret: (p: string) => void }) {
  const [f, setF] = useState({ fullName: u.fullName, phone: u.phone ?? "", telegram: u.telegram ?? "", roleCode: u.roleCode });
  const role = refs.roles.find((r) => r.code === f.roleCode);
  const [custom, setCustom] = useState(!!u.permissionsOverride);
  const base: Perms = role?.permissions ?? { sections: {}, scope: "all", pipelines: "*", channels: "*", sensitive: {} };
  const [perms, setPerms] = useState<Perms>(() => ({ ...base, ...(u.permissionsOverride ?? {}), sensitive: { ...base.sensitive, ...(u.permissionsOverride?.sensitive ?? {}) }, extra: { ...(base.extra ?? {}), ...(u.permissionsOverride?.extra ?? {}) } }));
  const shown = custom ? perms : base;
  const [busy, setBusy] = useState(false);
  const [blocking, setBlocking] = useState(false);
  const [pw, setPw] = useState<{ password: string; mustChange: boolean } | null>(null);
  const [hasAvatar, setHasAvatar] = useState(u.hasAvatar);
  const [v, setV] = useState(avatarV);
  const fileRef = useRef<HTMLInputElement>(null);
  const { data: sessions, reload: reloadSessions } = useData<Session[]>(`/api/admin/users/${u.id}/sessions`);
  const { data: logins, reload: reloadLogins } = useData<LoginEvent[]>(`/api/admin/users/${u.id}/logins`);
  const locked = u.lockedUntil && new Date(u.lockedUntil) > new Date();

  async function save() {
    setBusy(true);
    try {
      await api(`/api/admin/users/${u.id}`, {
        method: "PATCH",
        body: { fullName: f.fullName, phone: f.phone || null, telegram: f.telegram || null, roleCode: f.roleCode,
          permissionsOverride: custom ? { sections: perms.sections, scope: perms.scope, sensitive: perms.sensitive, extra: perms.extra ?? {} } : null },
      });
      toast("Збережено"); onChanged(); onClose();
    } catch (e) { toast((e as ApiError).message, true); }
    setBusy(false);
  }
  async function action(path: string, label: string, method = "POST") {
    try {
      const r = await api<{ temporaryPassword?: string }>(`/api/admin/users/${u.id}/${path}`, { method });
      if (r?.temporaryPassword) onSecret(r.temporaryPassword);
      toast(label); onChanged(); reloadSessions(); reloadLogins();
    } catch (e) { toast((e as ApiError).message, true); }
  }
  async function savePassword() {
    if (!pw || !passwordOk(pw.password)) return toast(`Пароль: ${PASSWORD_RULE.toLowerCase()}`, true);
    try {
      await api(`/api/admin/users/${u.id}/password`, { body: pw });
      toast("Пароль змінено, працівника виведено з усіх пристроїв"); setPw(null); reloadSessions();
    } catch (e) { toast((e as ApiError).message, true); }
  }
  async function upload(file: File) {
    const fd = new FormData(); fd.set("file", file);
    try {
      const res = await fetch(`/api/admin/users/${u.id}/avatar`, { method: "POST", body: fd });
      const b = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(b.message ?? "Не вдалося завантажити");
      setHasAvatar(true); setV(String(Date.now())); onChanged(); toast("Аватарку оновлено");
    } catch (e) { toast((e as Error).message, true); }
  }
  async function removeAvatar() {
    try { await api(`/api/admin/users/${u.id}/avatar`, { method: "DELETE" }); setHasAvatar(false); onChanged(); }
    catch (e) { toast((e as ApiError).message, true); }
  }

  return (
    <Modal wide title={u.fullName} onClose={onClose} footer={<>
      {!isSelf && (u.isActive
        ? <button className="btn btn-ghost" style={{ marginRight: "auto", color: "var(--error)" }} onClick={() => setBlocking(true)}>Заблокувати</button>
        : <button className="btn btn-ghost" style={{ marginRight: "auto" }} onClick={() => action("unblock", "Розблоковано")}>Розблокувати</button>)}
      <button className="btn btn-ghost" onClick={onClose}>Скасувати</button>
      <button className="btn btn-primary" disabled={busy} onClick={save}>Зберегти</button>
    </>}>
      <div className="user-head">
        <Avatar name={f.fullName} size="lg" src={avatarUrl(u.id, hasAvatar, v)} />
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => { const x = e.target.files?.[0]; if (x) upload(x); e.target.value = ""; }} />
          <button className="btn btn-sm" onClick={() => fileRef.current?.click()}>{hasAvatar ? "Змінити аватарку" : "Додати аватарку"}</button>
          {hasAvatar && <button className="btn btn-sm btn-ghost" onClick={removeAvatar}>Прибрати</button>}
        </div>
      </div>
      <div className="grid-2" style={{ gap: 10 }}>
        <div className="field"><label className="label">Імʼя та прізвище</label><input className="input" value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} /></div>
        <div className="field"><label className="label">Роль</label>
          <select className="select" value={f.roleCode} onChange={(e) => setF({ ...f, roleCode: e.target.value })}>{refs.roles.map((r) => <option key={r.code} value={r.code}>{r.name}</option>)}</select>
        </div>
        <div className="field"><label className="label">Телефон</label><input className="input" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></div>
        <div className="field"><label className="label">Telegram</label><input className="input" value={f.telegram} onChange={(e) => setF({ ...f, telegram: e.target.value })} /></div>
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 10, margin: "8px 0 12px" }}>
        <h3 style={{ flex: 1 }}>Права</h3>
        <label className="small" style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <input type="checkbox" checked={custom} onChange={(e) => { setCustom(e.target.checked); if (e.target.checked) setPerms(perms); }} />
          Особливі права (інакше - як у ролі «{role?.name}»)
        </label>
      </div>
      <PermEditor refs={refs} value={shown} onChange={setPerms} disabled={!custom} />

      <div className="divider" />
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <h3 style={{ flex: 1 }}>Вхід</h3>
        {locked && <button className="btn btn-sm" onClick={() => action("unlock", "Вхід розблоковано")}>Зняти блокування входу</button>}
        <button className="btn btn-sm" onClick={() => setPw(pw ? null : { password: "", mustChange: false })}>Задати пароль</button>
        <button className="btn btn-sm" onClick={async () => { if (await askConfirm({ title: "Скинути пароль?", text: "Старий пароль перестане працювати, система покаже тимчасовий.", ok: "Скинути" })) action("reset-password", "Пароль скинуто"); }}>Тимчасовий пароль</button>
        <button className="btn btn-sm" onClick={() => action("sessions", "Усі сеанси завершено", "DELETE")}>Вийти на всіх пристроях</button>
      </div>
      <div className="small muted" style={{ marginTop: 8 }}>
        Логін: {u.login}{locked ? ` · вхід призупинено після 3 невдалих спроб до ${dateTime(u.lockedUntil!)}` : ""}
      </div>
      {pw && (
        <div className="pw-box">
          <PasswordField value={pw.password} onChange={(password) => setPw({ ...pw, password })} label="Новий пароль" />
          <label className="small" style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <input type="checkbox" checked={pw.mustChange} onChange={(e) => setPw({ ...pw, mustChange: e.target.checked })} /> попросити змінити при наступному вході</label>
          <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
            <button className="btn btn-primary btn-sm" onClick={savePassword}>Зберегти пароль</button>
            <button className="btn btn-ghost btn-sm" onClick={() => setPw(null)}>Скасувати</button>
          </div>
        </div>
      )}
      {sessions && sessions.length > 0 && <div className="small muted" style={{ margin: "12px 0 4px" }}>Активні сеанси</div>}
      {sessions?.map((s, i) => (
        <div key={i} className="small log-row">
          <span className="ellipsis" style={{ flex: 1 }}>{s.userAgent ?? "Невідомий пристрій"}</span>
          <span className="muted">{s.ip ?? ""}</span>
          <span className="muted">{dateTime(s.lastSeenAt ?? s.createdAt)}</span>
        </div>
      ))}
      <div className="small muted" style={{ margin: "14px 0 4px" }}>Журнал входів</div>
      {!logins ? <div className="small muted">Завантаження…</div> : logins.length === 0 ? <div className="small muted">Ще не входив</div> : (
        <div className="login-log">
          {logins.map((l, i) => (
            <div key={i} className={`small log-row ${l.result === "ok" || l.result === "logout" ? "" : "bad"}`}>
              <span className="muted" style={{ width: 130, flexShrink: 0 }}>{dateTime(l.at)}</span>
              <span style={{ width: 230, flexShrink: 0 }}>{LOGIN_RESULT[l.result] ?? l.result}</span>
              <span className="muted" style={{ width: 120, flexShrink: 0 }}>{l.ip ?? ""}</span>
              <span className="ellipsis muted" style={{ flex: 1 }} title={l.userAgent ?? ""}>{deviceOf(l.userAgent)}</span>
            </div>
          ))}
        </div>
      )}
      {blocking && <BlockModal u={u} onClose={() => setBlocking(false)} onDone={() => { setBlocking(false); onChanged(); onClose(); }} />}
    </Modal>
  );
}

/** Коротко про пристрій з User-Agent: «Chrome · Mac», «Safari · iPhone» */
function deviceOf(ua: string | null) {
  if (!ua) return "";
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Mac OS X|Macintosh/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "";
  const br = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "";
  return [br, os].filter(Boolean).join(" · ") || ua.slice(0, 60);
}

/** Ролі-пресети (запис 116): створює і змінює адміністратор у самій CRM */
function RolesTab({ refs, canEdit, onChanged }: { refs: RolesRef; canEdit: boolean; onChanged: () => void }) {
  const [edit, setEdit] = useState<Role | "new" | null>(null);
  return (
    <>
      <p className="small muted" style={{ marginTop: -12, marginBottom: 16 }}>Роль - набір прав. Працівнику обирається роль, а в його картці можна додатково змінити окремі галочки.</p>
      <table className="table">
        <thead><tr><th>Роль</th><th className="num">Працівників</th><th /></tr></thead>
        <tbody>
          {refs.roles.map((r) => (
            <tr key={r.code} className="clickable" onClick={() => setEdit(r)}>
              <td><b>{r.name}</b></td>
              <td className="num">{r.usersCount}</td>
              <td style={{ textAlign: "right" }} className="muted small">{r.code === "admin" ? "повний доступ" : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {canEdit && <button className="btn" style={{ marginTop: 16 }} onClick={() => setEdit("new")}><Icon name="plus" size={16} /> Нова роль</button>}
      {edit && <RoleEditor refs={refs} role={edit === "new" ? null : edit} canEdit={canEdit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); onChanged(); }} />}
    </>
  );
}

function RoleEditor({ refs, role, canEdit, onClose, onSaved }: { refs: RolesRef; role: Role | null; canEdit: boolean; onClose: () => void; onSaved: () => void }) {
  const copyFrom = refs.roles.find((r) => r.code === "sales") ?? refs.roles[0];
  const [name, setName] = useState(role?.name ?? "");
  const [perms, setPerms] = useState<Perms>(role?.permissions ?? copyFrom?.permissions ?? { sections: {}, scope: "all", pipelines: "*", channels: "*", sensitive: {} });
  const [busy, setBusy] = useState(false);
  const isAdmin = role?.code === "admin";
  async function save() {
    if (name.trim().length < 2) return toast("Вкажіть назву ролі", true);
    setBusy(true);
    try {
      if (role) await api(`/api/admin/roles/${role.code}`, { method: "PATCH", body: isAdmin ? { name: name.trim() } : { name: name.trim(), permissions: perms } });
      else await api("/api/admin/roles", { body: { name: name.trim(), permissions: perms } });
      toast("Роль збережено"); onSaved();
    } catch (e) { toast((e as ApiError).message, true); setBusy(false); }
  }
  async function remove() {
    if (!role || !(await askConfirm({ title: `Видалити роль «${role.name}»?`, text: "Працівників у ній бути не повинно.", ok: "Видалити", danger: true }))) return;
    try { await api(`/api/admin/roles/${role.code}`, { method: "DELETE" }); toast("Роль видалено"); onSaved(); }
    catch (e) { toast((e as ApiError).message, true); }
  }
  return (
    <Modal wide title={role ? role.name : "Нова роль"} onClose={onClose} footer={<>
      {role && !isAdmin && canEdit && <button className="btn btn-ghost" style={{ marginRight: "auto", color: "var(--error)" }} onClick={remove}>Видалити роль</button>}
      <button className="btn btn-ghost" onClick={onClose}>Скасувати</button>
      {canEdit && <button className="btn btn-primary" disabled={busy} onClick={save}>Зберегти</button>}
    </>}>
      <div className="grid-2" style={{ gap: 10 }}>
        <div className="field"><label className="label">Назва ролі</label><input className="input" autoFocus={!role} value={name} disabled={!canEdit} onChange={(e) => setName(e.target.value)} placeholder="Наприклад: Консьєрж" /></div>
        {!role && <div className="field"><label className="label">Взяти права з ролі</label>
          <select className="select" defaultValue={copyFrom?.code} onChange={(e) => { const r = refs.roles.find((x) => x.code === e.target.value); if (r) setPerms(r.permissions); }}>
            {refs.roles.map((r) => <option key={r.code} value={r.code}>{r.name}</option>)}
          </select></div>}
      </div>
      {isAdmin ? <p className="small muted">Адміністратор має повний доступ до всього, його права не змінюються.</p>
        : <PermEditor refs={refs} value={perms} onChange={setPerms} disabled={!canEdit} />}
    </Modal>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return <><div>{label}</div>{children}</>;
}

function BlockModal({ u, onClose, onDone }: { u: User; onClose: () => void; onDone: () => void }) {
  const { data: users } = useData<UserLite[]>("/api/users");
  const [to, setTo] = useState("");
  async function block() {
    try { await api(`/api/admin/users/${u.id}/block`, { body: { transferToUserId: to || undefined } }); toast("Заблоковано"); onDone(); }
    catch (e) { toast((e as ApiError).message, true); }
  }
  return (
    <Modal title={`Заблокувати ${u.fullName}?`} onClose={onClose} footer={<><button className="btn btn-ghost" onClick={onClose}>Скасувати</button><button className="btn btn-primary" onClick={block}>Заблокувати</button></>}>
      <p>Працівника буде одразу виведено з усіх пристроїв. Переписка і історія залишаються.</p>
      <div className="field" style={{ marginTop: 16 }}><label className="label">Передати його відкриті угоди, клієнтів і задачі</label>
        <select className="select" value={to} onChange={(e) => setTo(e.target.value)}>
          <option value="">Нікому (залишити як є)</option>
          {users?.filter((x) => x.id !== u.id).map((x) => <option key={x.id} value={x.id}>{x.fullName}</option>)}
        </select>
      </div>
    </Modal>
  );
}
