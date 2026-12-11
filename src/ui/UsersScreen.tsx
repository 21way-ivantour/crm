"use client";
import { useState } from "react";
import { api, ApiError } from "./api";
import { askConfirm, askText, Avatar, Empty, Icon, Modal, toast } from "./components";
import { dateTime } from "./format";
import { ACTION, SCOPE, SECTION, SENSITIVE } from "./labels";
import { canDo, useMe } from "./Shell";
import type { UserLite } from "./types";
import { useData } from "./useData";

type Perms = { sections: Record<string, string[]>; scope: string; pipelines: "*" | string[]; channels: "*" | string[]; sensitive: Record<string, boolean>; extra?: Record<string, boolean> };
const EXTRA_LABEL: Record<string, string> = { pipelines_setup: "Налаштування воронок", task_templates: "Шаблони задач", exclude_contacts: "Позначати «Поза воронкою»" };
type Role = { id: string; code: string; name: string; permissions: Perms };
type RolesRef = { roles: Role[]; sections: string[]; actions: string[]; sensitive: string[] };
type User = {
  id: string; login: string; fullName: string; phone: string | null; telegram: string | null; isActive: boolean; lastLoginAt: string | null;
  roleCode: string; roleName: string; permissionsOverride: Partial<Perms> | null; lockedUntil: string | null;
};
type Session = { createdAt: string; lastSeenAt: string | null; ip: string | null; userAgent: string | null; expiresAt: string };

/** Користувачі: вхід лише за логіном і паролем від адміністратора, права - роль + галочки в картці */
export function UsersScreen() {
  const me = useMe();
  const { data: users, reload } = useData<User[]>("/api/admin/users");
  const { data: ref } = useData<RolesRef>("/api/admin/roles");
  const [open, setOpen] = useState<User | null>(null);
  const [adding, setAdding] = useState(false);
  const [secret, setSecret] = useState<{ login: string; password: string } | null>(null);

  return (
    <div className="page">
      <div className="page-head">
        <h1>Користувачі</h1>
        <div className="spacer" />
        {canDo(me, "users", "create") && <button className="btn btn-primary" onClick={() => setAdding(true)}><Icon name="plus" size={18} /> Користувач</button>}
      </div>
      {!users ? <div className="muted">Завантаження…</div> : users.length === 0 ? <Empty>Нікого немає</Empty> : (
        <table className="table">
          <thead><tr><th>Користувач</th><th>Логін</th><th>Роль</th><th>Останній вхід</th><th>Стан</th></tr></thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id} className="clickable" onClick={() => setOpen(u)}>
                <td><span style={{ display: "flex", gap: 10, alignItems: "center" }}><Avatar name={u.fullName} size="sm" /><b>{u.fullName}</b></span></td>
                <td className="muted">{u.login}</td>
                <td>{u.roleName}{u.permissionsOverride && <span className="pill" style={{ marginLeft: 8 }}>особливі права</span>}</td>
                <td className="muted">{u.lastLoginAt ? dateTime(u.lastLoginAt) : "ще не входив"}</td>
                <td>{u.isActive ? <span className="pill">Активний</span> : <span className="pill sev-high">Заблокований</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {open && ref && <UserCard u={open} refs={ref} isSelf={open.id === me.id} onClose={() => setOpen(null)} onChanged={reload} onSecret={(p) => setSecret({ login: open.login, password: p })} />}
      {adding && ref && <NewUserModal roles={ref.roles} onClose={() => setAdding(false)} onDone={(login, password) => { setAdding(false); reload(); setSecret({ login, password }); }} />}
      {secret && (
        <Modal title="Тимчасовий пароль" onClose={() => setSecret(null)} footer={<button className="btn btn-primary" onClick={() => setSecret(null)}>Я переписав</button>}>
          <p>Передайте працівнику особисто, не в месенджері. Пароль показується лише зараз, при першому вході система попросить задати свій.</p>
          <dl className="kv" style={{ fontSize: 15, marginTop: 16 }}>
            <dt>Логін</dt><dd><b>{secret.login}</b></dd>
            <dt>Пароль</dt><dd><code style={{ fontSize: 16, userSelect: "all" }}>{secret.password}</code></dd>
          </dl>
        </Modal>
      )}
    </div>
  );
}

function NewUserModal({ roles, onClose, onDone }: { roles: Role[]; onClose: () => void; onDone: (login: string, password: string) => void }) {
  const [f, setF] = useState({ fullName: "", login: "", roleCode: roles.find((r) => r.code === "manager")?.code ?? roles[0]?.code ?? "", phone: "", telegram: "" });
  const [busy, setBusy] = useState(false);
  async function save() {
    if (f.fullName.trim().length < 2 || !f.login.trim()) return toast("Вкажіть імʼя і логін", true);
    setBusy(true);
    try {
      const r = await api<{ login: string; temporaryPassword: string }>("/api/admin/users", {
        body: { fullName: f.fullName.trim(), login: f.login.trim(), roleCode: f.roleCode, phone: f.phone || undefined, telegram: f.telegram || undefined },
      });
      onDone(r.login, r.temporaryPassword);
    } catch (e) { toast((e as ApiError).message, true); setBusy(false); }
  }
  return (
    <Modal title="Новий користувач" onClose={onClose} footer={<><button className="btn btn-ghost" onClick={onClose}>Скасувати</button><button className="btn btn-primary" disabled={busy} onClick={save}>Створити</button></>}>
      <div className="field"><label className="label">Імʼя та прізвище</label><input className="input" autoFocus value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} /></div>
      <div className="grid-2" style={{ gap: 10 }}>
        <div className="field"><label className="label">Логін</label><input className="input" value={f.login} onChange={(e) => setF({ ...f, login: e.target.value.toLowerCase().replace(/\s/g, "") })} /></div>
        <div className="field"><label className="label">Роль</label>
          <select className="select" value={f.roleCode} onChange={(e) => setF({ ...f, roleCode: e.target.value })}>{roles.map((r) => <option key={r.code} value={r.code}>{r.name}</option>)}</select>
        </div>
      </div>
      <div className="grid-2" style={{ gap: 10 }}>
        <div className="field"><label className="label">Телефон</label><input className="input" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></div>
        <div className="field"><label className="label">Telegram</label><input className="input" value={f.telegram} onChange={(e) => setF({ ...f, telegram: e.target.value })} /></div>
      </div>
      <div className="small muted">Пароль система згенерує сама і покаже один раз.</div>
    </Modal>
  );
}

function UserCard({ u, refs, isSelf, onClose, onChanged, onSecret }: { u: User; refs: RolesRef; isSelf: boolean; onClose: () => void; onChanged: () => void; onSecret: (p: string) => void }) {
  const [f, setF] = useState({ fullName: u.fullName, phone: u.phone ?? "", telegram: u.telegram ?? "", roleCode: u.roleCode });
  const role = refs.roles.find((r) => r.code === f.roleCode);
  const [custom, setCustom] = useState(!!u.permissionsOverride);
  const base: Perms = role?.permissions ?? { sections: {}, scope: "all", pipelines: "*", channels: "*", sensitive: {} };
  const [perms, setPerms] = useState<Perms>(() => ({ ...base, ...(u.permissionsOverride ?? {}), sensitive: { ...base.sensitive, ...(u.permissionsOverride?.sensitive ?? {}) }, extra: { ...(base.extra ?? {}), ...(u.permissionsOverride?.extra ?? {}) } }));
  const shown = custom ? perms : base;
  const [busy, setBusy] = useState(false);
  const [blocking, setBlocking] = useState(false);
  const { data: sessions, reload: reloadSessions } = useData<Session[]>(`/api/admin/users/${u.id}/sessions`);

  function toggle(section: string, action: string) {
    const cur = new Set(perms.sections[section] ?? []);
    if (cur.has(action)) cur.delete(action); else cur.add(action);
    setPerms({ ...perms, sections: { ...perms.sections, [section]: refs.actions.filter((a) => cur.has(a)) } });
  }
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
      toast(label); onChanged(); reloadSessions();
    } catch (e) { toast((e as ApiError).message, true); }
  }

  return (
    <Modal wide title={u.fullName} onClose={onClose} footer={<>
      {!isSelf && (u.isActive
        ? <button className="btn btn-ghost" style={{ marginRight: "auto", color: "var(--error)" }} onClick={() => setBlocking(true)}>Заблокувати</button>
        : <button className="btn btn-ghost" style={{ marginRight: "auto" }} onClick={() => action("unblock", "Розблоковано")}>Розблокувати</button>)}
      <button className="btn btn-ghost" onClick={onClose}>Скасувати</button>
      <button className="btn btn-primary" disabled={busy} onClick={save}>Зберегти</button>
    </>}>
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
      <div className="checks">
        <div className="h" style={{ justifyContent: "flex-start" }}>Розділ</div>
        {refs.actions.map((a) => <div key={a} className="h">{ACTION[a] ?? a}</div>)}
        {refs.sections.filter((s) => s !== "chats").map((s) => (
          <Row key={s} label={s === "deals" ? "Угоди і переписка" : SECTION[s] ?? s}>
            {refs.actions.map((a) => (
              <div key={a} className="c"><input type="checkbox" disabled={!custom} checked={shown.sections[s]?.includes(a) ?? false} onChange={() => toggle(s, a)} /></div>
            ))}
          </Row>
        ))}
      </div>
      <div className="grid-2" style={{ marginTop: 16 }}>
        <div className="field"><label className="label">Які записи бачить</label>
          <select className="select" disabled={!custom} value={shown.scope} onChange={(e) => setPerms({ ...perms, scope: e.target.value })}>
            {Object.entries(SCOPE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </div>
        <div className="field"><label className="label">Чутливі дані</label>
          <div className="chips">
            {refs.sensitive.map((k) => (
              <label key={k} className="small" style={{ display: "flex", gap: 6, alignItems: "center" }}>
                <input type="checkbox" disabled={!custom} checked={shown.sensitive[k] === true} onChange={(e) => setPerms({ ...perms, sensitive: { ...perms.sensitive, [k]: e.target.checked } })} />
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
              <input type="checkbox" disabled={!custom} checked={shown.extra?.[k] === true} onChange={(e) => setPerms({ ...perms, extra: { ...(perms.extra ?? {}), [k]: e.target.checked } })} />
              {v}
            </label>
          ))}
        </div>
        <div className="small muted" style={{ marginTop: 6 }}>Адміністратор має ці права завжди. Видалення угод - галочка «Видалення» в рядку «Угоди».</div>
      </div>

      <div className="divider" />
      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <h3 style={{ flex: 1 }}>Вхід</h3>
        <button className="btn btn-sm" onClick={async () => { if (await askConfirm({ title: "Скинути пароль?", text: "Старий пароль перестане працювати.", ok: "Скинути" })) action("reset-password", "Пароль скинуто"); }}>Скинути пароль</button>
        <button className="btn btn-sm" onClick={() => action("sessions", "Усі сеанси завершено", "DELETE")}>Вийти на всіх пристроях</button>
      </div>
      <div className="small muted" style={{ marginTop: 8 }}>
        Логін: {u.login}{u.lockedUntil && new Date(u.lockedUntil) > new Date() ? ` · вхід тимчасово заблоковано після невдалих спроб до ${dateTime(u.lockedUntil)}` : ""}
      </div>
      {sessions && sessions.length > 0 && sessions.map((s, i) => (
        <div key={i} className="small" style={{ display: "flex", gap: 10, padding: "6px 0", borderBottom: "1px solid var(--hairline-soft)" }}>
          <span className="ellipsis" style={{ flex: 1 }}>{s.userAgent ?? "Невідомий пристрій"}</span>
          <span className="muted">{s.ip ?? ""}</span>
          <span className="muted">{dateTime(s.lastSeenAt ?? s.createdAt)}</span>
        </div>
      ))}
      {blocking && <BlockModal u={u} onClose={() => setBlocking(false)} onDone={() => { setBlocking(false); onChanged(); onClose(); }} />}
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
