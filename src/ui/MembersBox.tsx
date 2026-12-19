"use client";
import { useState } from "react";
import { api, ApiError } from "./api";
import { ACCOUNTS, PaymentModal, type Booking } from "./BookingsBox";
import { askConfirm, askText, toast } from "./components";
import { eur } from "./format";
import { canDo, useMe } from "./Shell";
import { useData } from "./useData";

type Pay = { id: string; paidAt: string; amountEur: string; type: string; account: string | null; comment: string | null };
type PlanPart = { amount?: number | null; due?: string | null };
type Passport = { fullNameLatin?: string; series?: string; number?: string; issuedAt?: string; validUntil?: string; issuedBy?: string; nationality?: string };
export type Member = {
  /** Розбіжність з таблицею після імпорту (запис 110) */
  mismatch?: string | null;
  id: string; clientId: string; dealId: string | null; dealTitle: string | null; dealClientId: string | null; dealClientName: string | null; departureId: string | null; departureTitle: string | null;
  name: string; birthDate: string | null; phone: string | null; telegram: string | null; instagram: string | null;
  passport: Passport | null; passportValidUntil: string | null;
  contractNo: string | null; contractDate: string | null; contractUrl: string | null; role: string | null; status: string; seats: number;
  managerName: string | null; account: string | null; paymentScheme: string | null; plan: { advance?: PlanPart; second?: PlanPart; final?: PlanPart } | null;
  priceEur: string | null; paidEur: string; balanceEur: string; dueDate: string | null; payerBookingId: string | null; payerName: string | null;
  visaSubmitted: string | null; visaSubmittedAt: string | null; visaReceived: boolean; visaReceivedAt: string | null;
  extraDays: string | null; accommodation: string | null; payMethod: string | null; comment: string | null; contractChanges: string | null;
  cancelledAt: string | null; cancelReason: string | null; payments: Pay[];
};

export const ROLES = ["Сам", "Дружина", "Чоловік", "Син", "Донька", "Мама", "Тато", "Друг", "Подруга", "Інше"];
const CHILD = new Set(["Син", "Донька", "Дитина"]);
const VISA = ["Потрібна віза", "Ми подали", "Подався сам", "Не потрібна"];
const STATUS_COLOR: Record<string, string> = { "Очікує оплати": "var(--accent2)", "Прострочено": "#dc2626", "Оплачено": "var(--accent)", "Дитина": "var(--muted)", "Відміна": "var(--muted)" };
export const day = (s: string | null | undefined) => (s ? new Date(`${s}T12:00:00Z`).toLocaleDateString("uk-UA") : "—");
const num = (s: string) => s.replace(",", ".").replace(/[\s€]/g, "");
const age = (b: string | null) => {
  if (!b) return null;
  const d = new Date(`${b}T12:00:00Z`), n = new Date();
  return n.getUTCFullYear() - d.getUTCFullYear() - (n.getUTCMonth() < d.getUTCMonth() || (n.getUTCMonth() === d.getUTCMonth() && n.getUTCDate() < d.getUTCDate()) ? 1 : 0);
};
/** Паспорт закінчується менше ніж за 6 місяців */
export const passportSoon = (v: string | null | undefined) => !!v && new Date(`${v}T12:00:00Z`).getTime() < Date.now() + 182 * 86400_000;

/** Учасники поїздки в угоді (записи 66, 67, 74): кожна людина окремо, з роллю, паспортом, візою й оплатами - без спливаючих вікон */
export function MembersBox({ dealId, hasDeparture, onChanged }: { dealId: string; hasDeparture: boolean; onChanged?: () => void }) {
  const me = useMe();
  const canView = canDo(me, "bookings", "view");
  const { data, reload } = useData<Member[]>(canView ? `/api/deals/${dealId}/members` : null, 30000);
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [pay, setPay] = useState<Member | null>(null);
  if (!canView) return null;
  const done = () => { reload(); onChanged?.(); };
  const people = (data ?? []).filter((m) => m.status !== "Відміна");
  const total = people.reduce((s, m) => s + Number(m.priceEur ?? 0), 0);
  const paid = people.reduce((s, m) => s + Number(m.paidEur), 0);

  return (
    <div className="members">
      <div className="members-head">
        <span className="label" style={{ margin: 0, flex: 1 }}>Учасники поїздки{people.length ? ` · ${people.length}` : ""}</span>
        {canDo(me, "bookings", "create") && !adding && <button className="btn btn-sm btn-ghost" onClick={() => setAdding(true)} disabled={!hasDeparture} title={hasDeparture ? "" : "Спершу оберіть виїзд"}>+ Учасник</button>}
      </div>
      {!hasDeparture && !data?.length && <div className="small muted">Оберіть виїзд угоди вище - тоді можна додати учасників.</div>}
      {people.length > 0 && (
        <div className="members-sum small">
          <span>Разом <b>{eur(total)}</b></span><span>Сплачено <b>{eur(paid)}</b></span>
          <span>{total - paid < 0 ? "Переплата" : "Залишок"} <b>{eur(Math.abs(total - paid))}</b></span>
        </div>
      )}
      {adding && <AddMember dealId={dealId} members={data ?? []} onClose={() => setAdding(false)} onDone={(id) => { setAdding(false); setOpen(id); done(); }} />}
      {data?.map((m) => (
        <div key={m.id} className={`member${open === m.id ? " open" : ""}`}>
          <button className="member-row" onClick={() => setOpen(open === m.id ? null : m.id)} aria-expanded={open === m.id}>
            <span className="member-line">
              <b className="ellipsis">{m.name}</b>
              {passportSoon(m.passportValidUntil) && <span className="pill pill-warn" title={`Паспорт дійсний до ${day(m.passportValidUntil)}`}>паспорт</span>}
              <span className="pill" style={{ color: STATUS_COLOR[m.status] }}>{m.status}</span>
            </span>
            <span className="member-line small">
              <span className="muted ellipsis">{[m.role, age(m.birthDate) != null ? `${age(m.birthDate)} р.` : null, m.contractNo ? `дог. №${m.contractNo}` : null].filter(Boolean).join(" · ") || "роль не вказано"}</span>
              <span className="member-money">{m.status === "Дитина" ? <span className="muted">платять батьки</span> : <>{eur(m.paidEur)} <span className="muted">з {eur(m.priceEur)}</span></>}</span>
            </span>
          </button>
          {open === m.id && <MemberEditor m={m} members={data} onSaved={done} onPay={() => setPay(m)} />}
        </div>
      ))}
      {pay && <PaymentModal booking={{ ...pay, contractNo: pay.contractNo ?? "" } as unknown as Booking} onClose={() => setPay(null)} onDone={() => { setPay(null); done(); }} />}
    </div>
  );
}

function AddMember({ dealId, members, onClose, onDone }: { dealId: string; members: Member[]; onClose: () => void; onDone: (id: string) => void }) {
  const first = members.length === 0;
  const adults = members.filter((m) => !CHILD.has(m.role ?? "") && m.status !== "Дитина" && m.status !== "Відміна");
  const [f, setF] = useState({ name: "", role: first ? "Сам" : "Дружина", phone: "", birthDate: "", payerBookingId: adults[0]?.id ?? "", priceEur: "" });
  const [busy, setBusy] = useState(false);
  const child = CHILD.has(f.role);
  async function save() {
    setBusy(true);
    try {
      const b = await api<{ id: string }>(`/api/deals/${dealId}/members`, { body: {
        name: first && f.role === "Сам" && !f.name ? null : f.name, role: f.role, phone: f.phone || null, birthDate: f.birthDate || null,
        payerBookingId: child ? f.payerBookingId || null : null, priceEur: f.priceEur ? num(f.priceEur) : null,
      } });
      toast("Учасника додано"); onDone(b.id);
    } catch (e) { toast((e as ApiError).message, true); setBusy(false); }
  }
  return (
    <div className="member-add">
      <div className="grid-2" style={{ gap: 8 }}>
        <div className="field"><label className="label">ПІБ{first && f.role === "Сам" ? " (порожньо - клієнт угоди)" : ""}</label><input className="input" autoFocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
        <div className="field"><label className="label">Роль</label>
          <select className="select" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>{ROLES.map((r) => <option key={r}>{r}</option>)}</select></div>
        <div className="field"><label className="label">{child ? "Телефон батьків" : "Телефон"}</label><input className="input" inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></div>
        <div className="field"><label className="label">Дата народження</label><input className="input" type="date" value={f.birthDate} onChange={(e) => setF({ ...f, birthDate: e.target.value })} /></div>
        {child
          ? <div className="field"><label className="label">Хто платить</label>
              <select className="select" value={f.payerBookingId} onChange={(e) => setF({ ...f, payerBookingId: e.target.value })}>
                <option value="">—</option>{adults.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select></div>
          : <div className="field"><label className="label">Вартість, € (порожньо - ціна виїзду)</label><input className="input" inputMode="decimal" value={f.priceEur} onChange={(e) => setF({ ...f, priceEur: e.target.value })} /></div>}
      </div>
      <div className="small muted" style={{ margin: "4px 0 8px" }}>{child ? "Дитина - окрема людина в заїзді; оплату вносить один з батьків." : "Кожен дорослий - свій договір і свої оплати."}</div>
      <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
        <button className="btn btn-sm btn-ghost" onClick={onClose}>Скасувати</button>
        <button className="btn btn-sm btn-primary" disabled={busy || (!f.name && !(first && f.role === "Сам"))} onClick={save}>Додати</button>
      </div>
    </div>
  );
}

type Form = {
  name: string; birthDate: string; phone: string; telegram: string; instagram: string;
  passport: Passport; role: string; contractNo: string; contractDate: string; contractUrl: string; priceEur: string; account: string; paymentScheme: string;
  payerBookingId: string; dueDate: string; plan: { advance: PlanPart; second: PlanPart; final: PlanPart };
  visaSubmitted: string; visaSubmittedAt: string; visaReceived: boolean; visaReceivedAt: string;
  accommodation: string; extraDays: string; payMethod: string; comment: string;
};
const formOf = (m: Member): Form => ({
  name: m.name, birthDate: m.birthDate ?? "", phone: m.phone ?? "", telegram: m.telegram ?? "", instagram: m.instagram ?? "",
  passport: { ...(m.passport ?? {}) }, role: m.role ?? "", contractNo: m.contractNo ?? "", contractDate: m.contractDate ?? "", contractUrl: m.contractUrl ?? "",
  priceEur: m.priceEur ?? "", account: m.account ?? "", paymentScheme: m.paymentScheme ?? "", payerBookingId: m.payerBookingId ?? "", dueDate: m.dueDate ?? "",
  plan: { advance: { ...(m.plan?.advance ?? {}) }, second: { ...(m.plan?.second ?? {}) }, final: { ...(m.plan?.final ?? {}) } },
  visaSubmitted: m.visaSubmitted ?? "", visaSubmittedAt: m.visaSubmittedAt ?? "", visaReceived: m.visaReceived, visaReceivedAt: m.visaReceivedAt ?? "",
  accommodation: m.accommodation ?? "", extraDays: m.extraDays ?? "", payMethod: m.payMethod ?? "", comment: m.comment ?? "",
});
const n = (s: string) => (s.trim() ? s.trim() : null);

/** Картка учасника всередині угоди: поля одразу на місці, один «Зберегти» на все */
function MemberEditor({ m, members, onSaved, onPay }: { m: Member; members: Member[]; onSaved: () => void; onPay: () => void }) {
  const me = useMe();
  const canEdit = canDo(me, "bookings", "edit");
  const seePass = me.permissions.sensitive.passport;
  const seeContacts = me.permissions.sensitive.contacts;
  const [f, setF] = useState<Form>(() => formOf(m));
  const [busy, setBusy] = useState(false);
  const dirty = JSON.stringify(f) !== JSON.stringify(formOf(m));
  const child = CHILD.has(f.role) || m.status === "Дитина";
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => ({ ...x, [k]: v }));
  const setP = (k: keyof Passport, v: string) => setF((x) => ({ ...x, passport: { ...x.passport, [k]: v } }));
  const setPlan = (k: "advance" | "second" | "final", field: "amount" | "due", v: string) =>
    setF((x) => ({ ...x, plan: { ...x.plan, [k]: { ...x.plan[k], [field]: field === "amount" ? (v ? Number(num(v)) : null) : v || null } } }));
  const input = (label: string, k: keyof Form, type = "text", wide = false) => (
    <div className={`field${wide ? " span-2" : ""}`}><label className="label">{label}</label>
      <input className="input" type={type} disabled={!canEdit} value={String(f[k] ?? "")} onChange={(e) => set(k, e.target.value as never)} /></div>
  );

  async function save() {
    setBusy(true);
    try {
      const plan = Object.fromEntries(Object.entries(f.plan).filter(([, p]) => p.amount || p.due));
      await api(`/api/bookings/${m.id}/member`, { method: "PUT", body: {
        client: { displayName: f.name, birthDate: f.birthDate || null, ...(seeContacts ? { phone: n(f.phone), telegram: n(f.telegram), instagram: n(f.instagram) } : {}) },
        ...(seePass ? { passport: f.passport } : {}),
        booking: {
          role: n(f.role), contractNo: n(f.contractNo), contractDate: f.contractDate || null, contractUrl: n(f.contractUrl),
          priceEur: f.priceEur ? num(f.priceEur) : null, account: n(f.account), paymentScheme: n(f.paymentScheme), dueDate: f.dueDate || null,
          payerBookingId: f.payerBookingId || null, plan: Object.keys(plan).length ? plan : null,
          visaSubmitted: n(f.visaSubmitted), visaSubmittedAt: f.visaSubmittedAt || null, visaReceived: f.visaReceived, visaReceivedAt: f.visaReceivedAt || null,
          accommodation: n(f.accommodation), extraDays: n(f.extraDays), payMethod: n(f.payMethod), comment: n(f.comment),
        },
      } });
      toast("Збережено"); onSaved();
    } catch (e) { toast((e as ApiError).message, true); }
    setBusy(false);
  }
  async function cancelBooking() {
    const reason = await askText({ title: `Відміна: ${m.name}`, label: "Причина відміни", required: true, ok: "Відмінити участь" });
    if (!reason) return;
    try { await api(`/api/bookings/${m.id}`, { method: "PATCH", body: { status: "Відміна", cancelReason: reason } }); toast("Участь відмінено"); onSaved(); }
    catch (e) { toast((e as ApiError).message, true); }
  }
  async function removePayment(p: Pay) {
    if (!(await askConfirm({ title: "Видалити оплату?", text: `${eur(p.amountEur)} від ${day(p.paidAt)}`, ok: "Видалити", danger: true }))) return;
    try { await api(`/api/payments/${p.id}`, { method: "DELETE" }); toast("Оплату видалено"); onSaved(); }
    catch (e) { toast((e as ApiError).message, true); }
  }
  const adults = members.filter((x) => x.id !== m.id && !CHILD.has(x.role ?? "") && x.status !== "Дитина");

  return (
    <div className="member-edit">
      <section>
        <h4>Особисте</h4>
        <div className="grid-2">
          {input("ПІБ", "name", "text", true)}
          <div className="field"><label className="label">Роль</label>
            <select className="select" disabled={!canEdit} value={f.role} onChange={(e) => set("role", e.target.value)}>
              <option value="">—</option>{[...new Set([...ROLES, "Дитина", f.role].filter(Boolean))].map((r) => <option key={r}>{r}</option>)}
            </select></div>
          {input("Дата народження", "birthDate", "date")}
          {seeContacts && <>{input(child ? "Телефон батьків" : "Телефон", "phone")}{input("Telegram", "telegram")}{input("Instagram", "instagram", "text", true)}</>}
        </div>
      </section>
      {seePass && (
        <section>
          <h4>Паспорт {passportSoon(f.passport.validUntil) && <span className="pill pill-warn">закінчується {day(f.passport.validUntil)}</span>}</h4>
          <div className="grid-2">
            <div className="field span-2"><label className="label">ПІБ латиницею</label><input className="input" disabled={!canEdit} placeholder="SURNAME NAME" value={f.passport.fullNameLatin ?? ""} onChange={(e) => setP("fullNameLatin", e.target.value.toUpperCase())} /></div>
            <div className="field"><label className="label">Серія</label><input className="input" disabled={!canEdit} value={f.passport.series ?? ""} onChange={(e) => setP("series", e.target.value.toUpperCase())} /></div>
            <div className="field"><label className="label">Номер</label><input className="input" disabled={!canEdit} value={f.passport.number ?? ""} onChange={(e) => setP("number", e.target.value)} /></div>
            <div className="field"><label className="label">Дата видачі</label><input className="input" type="date" disabled={!canEdit} value={f.passport.issuedAt ?? ""} onChange={(e) => setP("issuedAt", e.target.value)} /></div>
            <div className="field"><label className="label">Дійсний до</label><input className="input" type="date" disabled={!canEdit} value={f.passport.validUntil ?? ""} onChange={(e) => setP("validUntil", e.target.value)} /></div>
            <div className="field"><label className="label">Громадянство</label><input className="input" disabled={!canEdit} value={f.passport.nationality ?? ""} onChange={(e) => setP("nationality", e.target.value)} /></div>
            <div className="field"><label className="label">Ким виданий</label><input className="input" disabled={!canEdit} value={f.passport.issuedBy ?? ""} onChange={(e) => setP("issuedBy", e.target.value)} /></div>
          </div>
        </section>
      )}
      <section>
        <h4>Договір і оплати</h4>
        <div className="grid-2">
          {input("№ договору", "contractNo")}
          {input("Дата договору", "contractDate", "date")}
          {child
            ? <div className="field span-2"><label className="label">Хто платить</label>
                <select className="select" disabled={!canEdit} value={f.payerBookingId} onChange={(e) => set("payerBookingId", e.target.value)}>
                  <option value="">—</option>{adults.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select></div>
            : <>
              {input("Вартість, €", "priceEur")}
              <div className="field"><label className="label">Рахунок</label>
                <select className="select" disabled={!canEdit} value={f.account} onChange={(e) => set("account", e.target.value)}>
                  <option value="">—</option>{[...new Set([...ACCOUNTS, f.account].filter(Boolean))].map((a) => <option key={a}>{a}</option>)}
                </select></div>
              {input("Схема оплати", "paymentScheme")}
              {input("Оплатити до", "dueDate", "date")}
            </>}
          {input("Посилання на договір", "contractUrl", "text", true)}
        </div>
        {!child && (
          <div className="plan">
            {(["advance", "second", "final"] as const).map((k) => (
              <div key={k} className="plan-row">
                <span className="small">{k === "advance" ? "Аванс" : k === "second" ? "2-й платіж" : "Фінал"}</span>
                <input className="input" inputMode="decimal" placeholder="план, €" disabled={!canEdit} value={f.plan[k].amount ?? ""} onChange={(e) => setPlan(k, "amount", e.target.value)} />
                <input className="input" type="date" disabled={!canEdit} value={f.plan[k].due ?? ""} onChange={(e) => setPlan(k, "due", e.target.value)} />
              </div>
            ))}
          </div>
        )}
        {!child && (
          <div className="booking-pays">
            {m.payments.length === 0 && <div className="small muted">Оплат ще немає.</div>}
            {m.payments.map((p) => (
              <div key={p.id} className="small booking-pay">
                <span>{day(p.paidAt)}</span><span style={{ flex: 1 }}>{p.type}{p.account ? ` · ${p.account}` : ""}</span>
                <b>{p.type === "Повернення" ? "−" : ""}{eur(p.amountEur)}</b>
                {canDo(me, "payments", "delete") && <button className="link-muted" onClick={() => removePayment(p)} title="Видалити оплату">×</button>}
              </div>
            ))}
            <div className="booking-sums small">
              <span>Сплачено <b>{eur(m.paidEur)}</b></span>
              <span>{Number(m.balanceEur) < 0 ? "Переплата" : "Залишок"} <b>{eur(Math.abs(Number(m.balanceEur)))}</b></span>
              {canDo(me, "payments", "create") && m.status !== "Відміна" && <button className="btn btn-sm" onClick={onPay}>+ Оплата</button>}
            </div>
          </div>
        )}
      </section>
      <section>
        <h4>Віза</h4>
        <div className="grid-2">
          <div className="field"><label className="label">Подали на візу</label>
            <select className="select" disabled={!canEdit} value={f.visaSubmitted} onChange={(e) => set("visaSubmitted", e.target.value)}>
              <option value="">—</option>{[...new Set([...VISA, f.visaSubmitted].filter(Boolean))].map((v) => <option key={v}>{v}</option>)}
            </select></div>
          {input("Дата подачі", "visaSubmittedAt", "date")}
          <label className="field check"><input type="checkbox" disabled={!canEdit} checked={f.visaReceived} onChange={(e) => set("visaReceived", e.target.checked)} /> Візу отримано</label>
          {input("Дата отримання", "visaReceivedAt", "date")}
        </div>
      </section>
      <section>
        <h4>Інше</h4>
        <div className="grid-2">
          {input("Проживання (з ким)", "accommodation", "text", true)}
          {input("Додаткові дні", "extraDays")}
          {input("Як планує оплатити", "payMethod")}
          {input("Коментар", "comment", "text", true)}
        </div>
        {m.contractChanges && <details className="small muted"><summary>Зміни по договору</summary>{m.contractChanges.split(" | ").map((x, i) => <div key={i}>{x}</div>)}</details>}
      </section>
      {canEdit && (
        <div className="member-actions">
          {m.status !== "Відміна" && <button className="btn btn-sm btn-ghost" onClick={cancelBooking}>Відмінити участь</button>}
          <span style={{ flex: 1 }} />
          {dirty && <button className="btn btn-sm btn-ghost" onClick={() => setF(formOf(m))}>Скасувати</button>}
          <button className="btn btn-sm btn-primary" disabled={busy || !dirty} onClick={save}>Зберегти</button>
        </div>
      )}
      {m.status === "Відміна" && m.cancelReason && <div className="small">Причина відміни: {m.cancelReason}</div>}
    </div>
  );
}
