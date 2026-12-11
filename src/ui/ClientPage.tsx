"use client";
import { Fragment, useState } from "react";
import Link from "next/link";
import { api, ApiError } from "./api";
import { askConfirm, askText, Avatar, Empty, Icon, Modal, PlatformPill, toast } from "./components";
import { ClientDealPanel } from "./ClientDealPanel";
import { DupRow } from "./ClientsList";
import { dateTime, dayLabel, eur } from "./format";
import { PLATFORM } from "./labels";
import { canDo, useMe } from "./Shell";
import type { Client, ClientCard, Duplicate, TimelineItem, UserLite } from "./types";
import { useData, useRef0 } from "./useData";

type Tag = { id: string; code: string; name: string; color: string | null; group: string | null };
type Editable = Pick<Client, "displayName" | "firstName" | "lastName" | "birthDate" | "notes" | "responsibleUserId">;
const EDIT_KEYS: (keyof Editable)[] = ["displayName", "firstName", "lastName", "birthDate", "notes", "responsibleUserId"];

/** Сторінка клієнта: профіль, контакти, канали, мітки, угоди, обʼєднання і вся переписка по всіх месенджерах */
export function ClientPage({ id }: { id: string }) {
  const me = useMe();
  const { data: card, reload, error } = useData<ClientCard>(`/api/clients/${id}`, 20000);
  const { data: timeline } = useData<TimelineItem[]>(canDo(me, "chats", "view") ? `/api/clients/${id}/timeline` : null, 10000);
  const canEdit = canDo(me, "clients", "edit");
  const { data: dups, reload: reloadDups } = useData<Duplicate[]>(canEdit ? `/api/duplicates?clientId=${id}` : null);
  const tags = useRef0<Tag[]>("/api/tags");
  const users = useRef0<UserLite[]>("/api/users");
  const [editing, setEditing] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(false);

  if (error) return <div className="page"><Empty>{error}</Empty></div>;
  if (!card) return <div className="page muted">Завантаження…</div>;
  const c = card.client;
  if (c.id !== id && typeof window !== "undefined") window.history.replaceState(null, "", `/clients/${c.id}`);
  const tagOn = new Set(card.tags.map((t) => t.code));
  const totalWon = card.deals.filter((d) => d.status === "won").reduce((s, d) => s + Number(d.amountEur ?? 0), 0);

  async function toggleTag(code: string) {
    try { await api(`/api/clients/${c.id}/tags`, { body: { tag: code, on: !tagOn.has(code) } }); reload(); }
    catch (e) { toast((e as ApiError).message, true); }
  }
  async function addContact() {
    const v = await askText({ title: "Додати контакт", label: "Телефон або email", ok: "Додати" });
    if (!v?.trim()) return;
    const kind = v.includes("@") ? "email" : "phone";
    try {
      const r = await api<{ duplicates: string[] }>(`/api/clients/${c.id}/contacts`, { body: { kind, value: v.trim() } });
      toast(r.duplicates.length ? "Додано. Є схожі картки - перевірте підказки дублів" : "Контакт додано");
      reload(); reloadDups();
    } catch (e) { toast((e as ApiError).message, true); }
  }
  async function undo(mergeId: string, name: string) {
    if (!(await askConfirm({ title: "Розʼєднати картки?", text: `Картка «${name}» з її перепискою й угодами знову стане окремою.`, ok: "Розʼєднати" }))) return;
    try { await api(`/api/merges/${mergeId}/undo`, { method: "POST" }); toast("Обʼєднання скасовано"); reload(); }
    catch (e) { toast((e as ApiError).message, true); }
  }

  let lastDay = "";
  return (
    <div className="page">
      <div className="page-head">
        <Link href="/clients" className="icon-btn" aria-label="До списку"><Icon name="back" /></Link>
        <Avatar name={c.displayName} />
        <div>
          <h1>{c.displayName}</h1>
          <div className="small muted">
            Клієнт з {new Date(c.firstTouchAt ?? c.createdAt).toLocaleDateString("uk-UA")}
            {totalWon > 0 && <> · куплено на {eur(totalWon)}</>}
          </div>
        </div>
        <div className="spacer" />
        {canEdit && <button className="btn" onClick={() => setMergeOpen(true)}><Icon name="merge" size={18} /> Обʼєднати з…</button>}
        {canEdit && <button className="btn" onClick={() => setEditing(true)}>Редагувати</button>}
      </div>

      {canEdit && dups && dups.length > 0 && (
        <div className="card" style={{ marginBottom: 16 }}>
          <h3 style={{ marginBottom: 4 }}>Схоже, це та сама людина</h3>
          {dups.map((d) => <DupRow key={d.id} d={d} onDone={() => { reloadDups(); reload(); }} />)}
        </div>
      )}

      <div className="client-grid">
        <div>
          <div className="card">
            <h3 style={{ marginBottom: 12 }}>Профіль</h3>
            <dl className="kv">
              <dt>Імʼя</dt><dd>{[c.firstName, c.lastName].filter(Boolean).join(" ") || <span className="muted">—</span>}</dd>
              <dt>Телефон</dt><dd>{c.primaryPhone ?? <span className="muted">—</span>}</dd>
              <dt>Email</dt><dd className="ellipsis">{c.primaryEmail ?? <span className="muted">—</span>}</dd>
              <dt>День народження</dt><dd>{c.birthDate ? new Date(c.birthDate).toLocaleDateString("uk-UA") : <span className="muted">—</span>}</dd>
              <dt>Відповідальний</dt><dd>{users?.find((u) => u.id === c.responsibleUserId)?.fullName ?? "—"}</dd>
              {c.notes && <><dt>Нотатки</dt><dd style={{ whiteSpace: "pre-wrap" }}>{c.notes}</dd></>}
            </dl>
          </div>

          <div className="card">
            <div style={{ display: "flex", alignItems: "center", marginBottom: 12 }}>
              <h3 style={{ flex: 1 }}>Контакти й канали</h3>
              {canEdit && <button className="btn btn-sm" onClick={addContact}><Icon name="plus" size={16} /> Контакт</button>}
            </div>
            {card.contacts.map((k) => (
              <div key={k.id} className="small" style={{ display: "flex", gap: 8, padding: "6px 0" }}>
                <span className="muted" style={{ width: 70 }}>{k.kind === "phone" ? "Телефон" : "Email"}</span>
                <span className="ellipsis" style={{ flex: 1 }}>{k.value}</span>
                <span className="muted">{k.origin === "manual" ? "вручну" : k.origin === "text" ? "з переписки" : k.origin === "import" ? "імпорт" : "профіль"}</span>
              </div>
            ))}
            {card.identities.map((i) => (
              <div key={i.identity.id} className="small" style={{ display: "flex", gap: 8, padding: "6px 0", alignItems: "center" }}>
                <PlatformPill platform={i.account.platform} />
                <span className="ellipsis" style={{ flex: 1, minWidth: 0 }} title={i.account.name}>{i.identity.username ? `@${i.identity.username}` : i.identity.displayName ?? i.identity.externalUserId}</span>
              </div>
            ))}
            {card.contacts.length === 0 && card.identities.length === 0 && <div className="small muted">Немає</div>}
          </div>

          <div className="card">
            <h3 style={{ marginBottom: 12 }}>Мітки</h3>
            <div className="chips">
              {(tags ?? []).map((t) => (
                <button key={t.code} className={`chip ${tagOn.has(t.code) ? "active" : ""}`} disabled={!canEdit} onClick={() => toggleTag(t.code)}>{t.name}</button>
              ))}
            </div>
          </div>

          {card.merges.length > 0 && (
            <div className="card">
              <h3 style={{ marginBottom: 8 }}>Обʼєднані картки</h3>
              {card.merges.map((m) => (
                <div key={m.id} className="small" style={{ display: "flex", gap: 8, padding: "8px 0", alignItems: "center", borderTop: "1px solid var(--hairline-soft)" }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div className="ellipsis"><b>{m.mergedName}</b></div>
                    <div className="muted">{m.reason} · {dateTime(m.createdAt)}</div>
                  </div>
                  {canEdit && <button className="btn btn-sm btn-ghost" onClick={() => undo(m.id, m.mergedName)}>Розʼєднати</button>}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="card" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <h3>Угода</h3>
          <ClientDealPanel clientId={c.id} hideClient onChanged={reload} />
        </div>

        <div className="card timeline">
          <h3 style={{ marginBottom: 12 }}>Уся переписка</h3>
          {!timeline ? <div className="muted small">{canDo(me, "chats", "view") ? "Завантаження…" : "Немає доступу до чатів"}</div>
            : timeline.length === 0 ? <div className="muted small">Повідомлень ще немає</div>
            : <div className="messages" style={{ padding: 0, background: "transparent" }}>
              {timeline.map(({ message: m, platform, account }) => {
                const day = dayLabel(m.sentAt);
                const sep = day !== lastDay ? <div className="day-sep">{day}</div> : null;
                lastDay = day;
                const out = m.direction === "out";
                return (
                  <Fragment key={m.id}>
                    {sep}
                    <div className={`msg ${out ? "out" : ""} ${m.senderType === "automation" ? "auto" : ""} ${m.deletedAt ? "deleted" : ""}`} style={m.senderType === "automation" ? { alignSelf: "flex-end" } : undefined}>
                      {m.text ?? <span style={{ opacity: .7 }}>📎 вкладення</span>}
                      <div className="msg-meta">{PLATFORM[platform]?.name ?? platform} · {account} · {new Date(m.sentAt).toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit" })}</div>
                    </div>
                  </Fragment>
                );
              })}
            </div>}
          <Link href={`/clients/${c.id}`} className="small muted" style={{ marginTop: 12, display: "block" }}>Відповісти - у робочому місці угоди</Link>
        </div>
      </div>

      {editing && <EditClientModal c={c} users={users ?? []} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); reload(); }} />}
      {mergeOpen && <MergeModal primary={c} onClose={() => setMergeOpen(false)} onDone={() => { setMergeOpen(false); reload(); }} />}
    </div>
  );
}

export function EditClientModal({ c, users, onClose, onSaved }: { c: Client; users: UserLite[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<Editable>({ displayName: c.displayName, firstName: c.firstName, lastName: c.lastName, birthDate: c.birthDate, notes: c.notes, responsibleUserId: c.responsibleUserId });
  const [busy, setBusy] = useState(false);
  const set = (k: keyof Editable, v: string) => setF({ ...f, [k]: k === "displayName" ? v : v || null });
  async function save() {
    const patch: Partial<Editable> = {};
    const expected: Partial<Editable> = {};
    for (const k of EDIT_KEYS) if ((f[k] ?? null) !== (c[k] ?? null)) { (patch as Record<string, unknown>)[k] = f[k]; (expected as Record<string, unknown>)[k] = c[k]; }
    if (Object.keys(patch).length === 0) return onClose();
    setBusy(true);
    try { await api(`/api/clients/${c.id}`, { method: "PATCH", body: { patch, expected } }); toast("Збережено"); onSaved(); }
    catch (e) { toast((e as ApiError).message, true); setBusy(false); }
  }
  return (
    <Modal title="Редагувати клієнта" onClose={onClose} footer={<><button className="btn btn-ghost" onClick={onClose}>Скасувати</button><button className="btn btn-primary" disabled={busy} onClick={save}>Зберегти</button></>}>
      <div className="field"><label className="label">Як показувати</label><input className="input" value={f.displayName} onChange={(e) => set("displayName", e.target.value)} /></div>
      <div className="grid-2" style={{ gap: 10 }}>
        <div className="field"><label className="label">Імʼя</label><input className="input" value={f.firstName ?? ""} onChange={(e) => set("firstName", e.target.value)} /></div>
        <div className="field"><label className="label">Прізвище</label><input className="input" value={f.lastName ?? ""} onChange={(e) => set("lastName", e.target.value)} /></div>
      </div>
      <div className="grid-2" style={{ gap: 10 }}>
        <div className="field"><label className="label">День народження</label><input className="input" type="date" value={f.birthDate ?? ""} onChange={(e) => set("birthDate", e.target.value)} /></div>
        <div className="field"><label className="label">Відповідальний</label>
          <select className="select" value={f.responsibleUserId ?? ""} onChange={(e) => set("responsibleUserId", e.target.value)}>
            <option value="">—</option>{users.map((u) => <option key={u.id} value={u.id}>{u.fullName}</option>)}
          </select>
        </div>
      </div>
      <div className="field"><label className="label">Нотатки</label><textarea className="textarea" rows={4} value={f.notes ?? ""} onChange={(e) => set("notes", e.target.value)} /></div>
    </Modal>
  );
}

export function MergeModal({ primary, onClose, onDone }: { primary: Client; onClose: () => void; onDone: () => void }) {
  const [q, setQ] = useState("");
  const { data } = useData<Client[]>(q.trim().length >= 2 ? `/api/clients?q=${encodeURIComponent(q.trim())}&limit=10` : null);
  async function merge(other: Client) {
    if (!(await askConfirm({ title: "Обʼєднати картки?", text: `Усе з картки «${other.displayName}» (переписка, угоди) переїде в «${primary.displayName}». Скасувати можна тут же.`, ok: "Обʼєднати" }))) return;
    try { await api(`/api/clients/${primary.id}/merge`, { body: { otherClientId: other.id, reason: "Вручну" } }); toast("Картки обʼєднано"); onDone(); }
    catch (e) { toast((e as ApiError).message, true); }
  }
  return (
    <Modal title={`Обʼєднати з «${primary.displayName}»`} onClose={onClose}>
      <input className="input" autoFocus placeholder="Імʼя, телефон або @нік іншої картки" value={q} onChange={(e) => setQ(e.target.value)} />
      <div style={{ marginTop: 12 }}>
        {data?.filter((x) => x.id !== primary.id).map((x) => (
          <div key={x.id} className="conv" onClick={() => merge(x)}>
            <Avatar name={x.displayName} size="sm" />
            <div className="conv-body"><div className="conv-name">{x.displayName}</div><div className="small muted">{x.primaryPhone ?? x.primaryEmail ?? ""}</div></div>
          </div>
        ))}
        {data && data.length === 0 && <div className="small muted">Нікого не знайдено</div>}
      </div>
    </Modal>
  );
}
