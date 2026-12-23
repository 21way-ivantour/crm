"use client";
import { useMemo, useState } from "react";
import type { InviteList as Data, InviteRow } from "../domain/invite";
import { api, ApiError } from "./api";
import { Avatar, Empty, Icon, toast } from "./components";
import { dateTime, num, timeShort } from "./format";
import { rememberInvite } from "./QuickReplies";
import { canDo, useMe, useTabs } from "./Shell";
import type { UserLite } from "./types";
import { useData, useRef0 } from "./useData";

const PAGE = 100;
/** Стільки вкладок відкриваємо за раз */
const OPEN_MAX = 15;
const PERIODS = [["any", "Увесь час", 0], ["1m", "1 місяць", 30], ["3m", "3 місяці", 90], ["12m", "Рік", 365]] as const;
const MATCH: Record<InviteRow["match"], string> = { departure: "саме цей заїзд", direction: "цей напрямок", country: "" };

/** «Кого запросити» (запис 133): люди, які питали про напрямок виїзду і не купили */
export function InviteList({ departureId }: { departureId: string }) {
  const me = useMe();
  const tabs = useTabs();
  const users = useRef0<UserLite[]>("/api/users");
  const { data, setData, reload } = useData<Data>(`/api/departures/${departureId}/invite`, 60000, { keep: true });
  const [period, setPeriod] = useState<(typeof PERIODS)[number][0]>("any");
  const [hideInvited, setHideInvited] = useState(true);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [shown, setShown] = useState(PAGE);
  const canEdit = canDo(me, "deals", "edit");
  const days = PERIODS.find((p) => p[0] === period)![2];
  const rows = useMemo(() => (data?.rows ?? []).filter((r) => (!hideInvited || !r.invitedAt) && (!days || (r.lastAt && Date.now() - +new Date(r.lastAt) < days * 86400_000))), [data, hideInvited, days]);
  const invited = data?.rows.filter((r) => r.invitedAt).length ?? 0;

  function open(list: InviteRow[]) {
    rememberInvite(departureId, list.map((r) => r.clientId));
    tabs.openMany(list.map((r) => ({ id: r.clientId, name: r.name, deal: r.dealId })));
  }
  async function mark(r: InviteRow) {
    const on = !r.invitedAt;
    if (data) setData({ ...data, rows: data.rows.map((x) => (x.clientId === r.clientId ? { ...x, invitedAt: on ? new Date().toISOString() : null, invitedBy: on ? me.fullName : null } : x)) });
    try { await api(`/api/departures/${departureId}/invite`, { body: { clientId: r.clientId, invited: on } }); }
    catch (e) { toast((e as ApiError).message, true); reload(); }
  }
  const pick = (id: string) => { const next = new Set(picked); if (next.has(id)) next.delete(id); else if (next.size < OPEN_MAX) next.add(id); else toast(`За раз можна відкрити до ${OPEN_MAX} людей`, true); setPicked(next); };

  if (!data) return <div className="muted">Завантаження…</div>;
  return (
    <>
      <div className="invite-bar">
        <div className="seg">{PERIODS.map(([k, label]) => <button key={k} className={period === k ? "on" : ""} onClick={() => { setPeriod(k); setShown(PAGE); }}>{label}</button>)}</div>
        {invited > 0 && <label className="check-line"><input type="checkbox" checked={hideInvited} onChange={(e) => setHideInvited(e.target.checked)} /> Сховати запрошених ({num(invited)})</label>}
        <span className="muted">{num(rows.length)}{data.total > data.rows.length ? ` з ${num(data.total)}` : ""}</span>
        <div className="spacer" />
        {picked.size > 0 && <button className="btn btn-ghost btn-sm" onClick={() => setPicked(new Set())}>Зняти вибір</button>}
        <button className="btn btn-primary btn-sm" disabled={!picked.size} onClick={() => { open(rows.filter((r) => picked.has(r.clientId))); setPicked(new Set()); }}>Відкрити вибраних{picked.size ? ` (${picked.size})` : ""}</button>
      </div>
      {rows.length === 0 ? <Empty>Немає кого запросити</Empty> : (
        <div className="card today-list">
          {rows.slice(0, shown).map((r) => {
            const user = users?.find((u) => u.id === r.responsibleUserId)?.fullName;
            return (
              <div key={r.clientId} className={`today-row invite ${r.invitedAt ? "off" : ""}`} onClick={() => open([r])}>
                <input type="checkbox" aria-label={`Вибрати: ${r.name}`} checked={picked.has(r.clientId)} onClick={(e) => e.stopPropagation()} onChange={() => pick(r.clientId)} />
                <Avatar name={r.name} src={r.avatar} size="sm" />
                <div className="today-who">
                  <div className="today-name ellipsis">{r.name}</div>
                  <div className="small muted ellipsis">{[r.asked?.replace(/^Тур_/, ""), MATCH[r.match]].filter(Boolean).join(" · ")}</div>
                </div>
                <div className="today-text">{r.lastText ? <span>{r.lastDir === "out" ? "Ви: " : ""}{r.lastText}</span> : <span className="muted">{r.phone ?? "Переписки немає"}</span>}</div>
                <div className="small muted ellipsis" title={r.lostReason ?? r.kommo ?? undefined}>{r.lostReason ?? r.kommo ?? r.stage ?? ""}</div>
                <div className="today-when small muted" title={r.lastAt ? dateTime(r.lastAt) : undefined}>{timeShort(r.lastAt)}</div>
                <div className="today-user">{user && <Avatar name={user} size="xs" />}</div>
                {canEdit && (
                  <div className="today-acts" onClick={(e) => e.stopPropagation()}>
                    <button className={`btn btn-xs ${r.invitedAt ? "" : "btn-ghost"}`} title={r.invitedAt ? `${r.invitedBy ?? ""} ${dateTime(r.invitedAt)}`.trim() : undefined} onClick={() => mark(r)}>
                      {r.invitedAt ? <><Icon name="check" size={14} /> Запрошено</> : "Позначити запрошеним"}
                    </button>
                  </div>
                )}
              </div>
            );
          })}
          {rows.length > shown && <button className="btn btn-sm btn-ghost today-more" onClick={() => setShown(shown + PAGE)}>Ще {num(Math.min(PAGE, rows.length - shown))}</button>}
        </div>
      )}
    </>
  );
}
