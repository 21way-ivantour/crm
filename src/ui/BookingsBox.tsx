"use client";
import { useState } from "react";
import { api, ApiError } from "./api";
import { askConfirm, askText, Modal, toast } from "./components";
import { eur } from "./format";
import { canDo, useMe } from "./Shell";
import { useData } from "./useData";

type Payment = { id: string; paidAt: string; amountEur: string; type: string; account: string | null; comment: string | null; mismatch?: string | null };
export type Booking = {
  id: string; contractNo: string; seats: number; contractDate: string | null; status: string; priceEur: string | null; dueDate: string | null; dealId: string | null;
  departureTitle: string | null; departureStart: string | null; paidEur: string; balanceEur: string; cancelReason: string | null; managerName: string | null;
  payerName: string | null; contractUrl: string | null; comment: string | null; payments: Payment[]; mismatch?: string | null;
};
type Dep = { departure: { id: string; title: string; startDate: string | null; priceEur?: string | null } };

const day = (s: string | null) => (s ? new Date(`${s}T12:00:00Z`).toLocaleDateString("uk-UA") : "—");
const today = () => new Date().toISOString().slice(0, 10);
const num = (s: string) => s.replace(",", ".").replace(/[\s€]/g, "");
const STATUS_COLOR: Record<string, string> = { "Очікує оплати": "var(--accent2)", "Прострочено": "#dc2626", "Оплачено": "var(--accent)", "Дитина": "var(--muted)", "Відміна": "var(--muted)" };
export const ACCOUNTS = ["ФОП Колєнов Міхаіл", "ФОП Решетник Іван", "Європейський рахунок", "Готівка"];

/** Броні й оплати клієнта (запис 53): договір, виїзд, сплачено/залишок, оплати, додати оплату, відміна з причиною */
export function BookingsBox({ clientId, dealId, onChanged }: { clientId: string; dealId?: string; onChanged?: () => void }) {
  const me = useMe();
  const canView = canDo(me, "bookings", "view");
  const { data, reload } = useData<Booking[]>(canView ? `/api/clients/${clientId}/bookings` : null, 30000);
  const [pay, setPay] = useState<Booking | null>(null);
  const [create, setCreate] = useState(false);
  if (!canView) return null;
  const canPay = canDo(me, "payments", "create");
  const canEdit = canDo(me, "bookings", "edit");
  const done = () => { reload(); onChanged?.(); };

  async function cancel(b: Booking) {
    const reason = await askText({ title: `Відміна договору №${b.contractNo}`, label: "Причина відміни", required: true, ok: "Відмінити бронь" });
    if (!reason) return;
    const kept = await askText({ title: "Утримано, €", label: "Скільки утримали (можна залишити порожнім)", ok: "Зберегти" });
    try { await api(`/api/bookings/${b.id}`, { method: "PATCH", body: { status: "Відміна", cancelReason: reason, retainedEur: kept ? num(kept) : null } }); toast("Бронь відмінено"); done(); }
    catch (e) { toast((e as ApiError).message, true); }
  }
  async function removePayment(p: Payment) {
    if (!(await askConfirm({ title: "Видалити оплату?", text: `${eur(p.amountEur)} від ${day(p.paidAt)}`, ok: "Видалити", danger: true }))) return;
    try { await api(`/api/payments/${p.id}`, { method: "DELETE" }); toast("Оплату видалено"); done(); }
    catch (e) { toast((e as ApiError).message, true); }
  }

  return (
    <div style={{ marginTop: 16 }}>
      <div className="label" style={{ display: "flex", alignItems: "center" }}>
        <span style={{ flex: 1 }}>Броні й оплати</span>
        {canDo(me, "bookings", "create") && <button className="btn btn-sm btn-ghost" style={{ height: 22 }} onClick={() => setCreate(true)}>+ Бронь</button>}
      </div>
      {!data && <div className="small muted">Завантаження…</div>}
      {data?.length === 0 && <div className="small muted">Броней ще немає.</div>}
      {data?.map((b) => (
        <div key={b.id} className={`booking-card ${b.mismatch ? "mismatch" : ""}`}>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <b className="ellipsis" style={{ flex: 1 }}>№{b.contractNo} · {b.departureTitle ?? "виїзд не вказано"}{b.seats > 1 ? ` · ${b.seats} місця` : ""}</b>
            <span className="pill" style={{ color: STATUS_COLOR[b.status] }}>{b.status}</span>
          </div>
          <div className="booking-sums small">
            <span>Вартість <b>{eur(b.priceEur)}</b></span>
            <span>Сплачено <b>{eur(b.paidEur)}</b></span>
            {Number(b.balanceEur) < 0
              ? <span>Переплата <b>{eur(-Number(b.balanceEur))}</b></span>
              : <span>Залишок <b style={{ color: Number(b.balanceEur) > 0 ? "var(--accent2-active)" : undefined }}>{eur(b.balanceEur)}</b></span>}
          </div>
          <div className="small muted">
            Договір {day(b.contractDate)}{b.dueDate && b.status !== "Відміна" ? ` · оплатити до ${day(b.dueDate)}` : ""}{b.managerName ? ` · ${b.managerName}` : ""}
            {b.payerName ? ` · ${b.status === "Дитина" ? "батьки" : "платник"} ${b.payerName}` : ""}
          </div>
          {b.status === "Відміна" && b.cancelReason && <div className="small">Причина відміни: {b.cancelReason}</div>}
          {b.mismatch && <div className="mismatch-note small" title="Таблиця головніша: при завантаженні її дані перезаписують CRM">Розбіжність з таблицею: {b.mismatch}</div>}
          {b.payments.length > 0 && (
            <div className="booking-pays">
              {b.payments.map((p) => (
                <div key={p.id} className={`small booking-pay ${p.mismatch ? "mismatch" : ""}`} title={p.mismatch ? "Цієї оплати немає в таблиці" : undefined}>
                  <span>{day(p.paidAt)}</span><span style={{ flex: 1 }}>{p.type}{p.account ? ` · ${p.account}` : ""}</span>
                  <b>{p.type === "Повернення" ? "−" : ""}{eur(p.amountEur)}</b>
                  {canDo(me, "payments", "delete") && <button className="link-muted" onClick={() => removePayment(p)} title="Видалити оплату">×</button>}
                </div>
              ))}
            </div>
          )}
          <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
            {canPay && b.status !== "Відміна" && <button className="btn btn-sm" onClick={() => setPay(b)}>+ Оплата</button>}
            {b.contractUrl && <a className="btn btn-sm btn-ghost" href={b.contractUrl} target="_blank" rel="noreferrer">Договір</a>}
            {canEdit && b.status !== "Відміна" && <button className="btn btn-sm btn-ghost" onClick={() => cancel(b)}>Відміна</button>}
          </div>
        </div>
      ))}
      {pay && <PaymentModal booking={pay} onClose={() => setPay(null)} onDone={() => { setPay(null); done(); }} />}
      {create && <BookingModal clientId={clientId} dealId={dealId} onClose={() => setCreate(false)} onDone={() => { setCreate(false); done(); }} />}
    </div>
  );
}

export function PaymentModal({ booking, onClose, onDone }: { booking: Booking; onClose: () => void; onDone: () => void }) {
  const first = booking.payments.filter((p) => p.type !== "Повернення").length === 0;
  const [f, setF] = useState({ paidAt: today(), amountEur: first ? "" : booking.balanceEur, type: first ? "Аванс" : "2 оплата", account: booking.payments.find((p) => p.account)?.account ?? ACCOUNTS[0]!, comment: "" });
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try {
      await api(`/api/bookings/${booking.id}/payments`, { body: { ...f, amountEur: num(f.amountEur), comment: f.comment || null } });
      toast("Оплату додано"); onDone();
    } catch (e) { toast((e as ApiError).message, true); setBusy(false); }
  }
  return (
    <Modal title={`Оплата · договір №${booking.contractNo}`} onClose={onClose}
      footer={<><button className="btn btn-ghost" onClick={onClose}>Скасувати</button><button className="btn btn-primary" disabled={busy || !f.amountEur} onClick={save}>Додати оплату</button></>}>
      <div className="grid-2" style={{ gap: 10 }}>
        <div className="field"><label className="label">Сума, €</label><input className="input" inputMode="decimal" autoFocus value={f.amountEur} onChange={(e) => setF({ ...f, amountEur: e.target.value })} /></div>
        <div className="field"><label className="label">Дата</label><input className="input" type="date" value={f.paidAt} onChange={(e) => setF({ ...f, paidAt: e.target.value })} /></div>
        <div className="field"><label className="label">Тип</label>
          <select className="select" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}>
            {["Аванс", "2 оплата", "Повна оплата", "Повернення"].map((t) => <option key={t}>{t}</option>)}
          </select></div>
        <div className="field"><label className="label">Рахунок</label>
          <select className="select" value={f.account} onChange={(e) => setF({ ...f, account: e.target.value })}>
            {[...new Set([f.account, ...ACCOUNTS])].map((t) => <option key={t}>{t}</option>)}
          </select></div>
      </div>
      <div className="field"><label className="label">Коментар</label><input className="input" value={f.comment} onChange={(e) => setF({ ...f, comment: e.target.value })} /></div>
      <div className="small muted">Залишок зараз {eur(booking.balanceEur)}. Перша оплата робить людину клієнтом і переводить угоду у воронку «Продукт».</div>
    </Modal>
  );
}

function BookingModal({ clientId, dealId, onClose, onDone }: { clientId: string; dealId?: string; onClose: () => void; onDone: () => void }) {
  const { data: deps } = useData<Dep[]>("/api/departures");
  const upcoming = (deps ?? []).filter((d) => !d.departure.startDate || d.departure.startDate >= today());
  const [f, setF] = useState({ departureId: "", priceEur: "", contractNo: "" });
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try {
      await api("/api/bookings", { body: { clientId, dealId: dealId ?? null, departureId: f.departureId, priceEur: f.priceEur ? num(f.priceEur) : null, contractNo: f.contractNo || null } });
      toast("Бронь створено"); onDone();
    } catch (e) { toast((e as ApiError).message, true); setBusy(false); }
  }
  return (
    <Modal title="Нова бронь" onClose={onClose}
      footer={<><button className="btn btn-ghost" onClick={onClose}>Скасувати</button><button className="btn btn-primary" disabled={busy || !f.departureId} onClick={save}>Створити</button></>}>
      <div className="field"><label className="label">Виїзд</label>
        <select className="select" value={f.departureId} onChange={(e) => setF({ ...f, departureId: e.target.value })}>
          <option value="">— оберіть виїзд —</option>
          {upcoming.map((d) => <option key={d.departure.id} value={d.departure.id}>{d.departure.title}{d.departure.startDate ? ` · ${day(d.departure.startDate)}` : ""}</option>)}
        </select></div>
      <div className="grid-2" style={{ gap: 10 }}>
        <div className="field"><label className="label">Вартість, € (порожньо - ціна виїзду)</label><input className="input" inputMode="decimal" value={f.priceEur} onChange={(e) => setF({ ...f, priceEur: e.target.value })} /></div>
        <div className="field"><label className="label">№ договору (порожньо - наступний)</label><input className="input" value={f.contractNo} onChange={(e) => setF({ ...f, contractNo: e.target.value })} /></div>
      </div>
    </Modal>
  );
}
