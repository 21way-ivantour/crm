"use client";
import { useState } from "react";
import { api, ApiError } from "./api";
import { Avatar, Empty, PlatformIcon, toast } from "./components";
import { dateTime } from "./format";
import { PLATFORM } from "./labels";
import { canDo, useMe, useTabs } from "./Shell";
import { useData } from "./useData";

type Match = { id: string; clientId: string; name: string; avatarUrl: string | null; reason: string; platform: string | null; account: string | null; username: string | null; lastText: string | null; lastAt: string | null };

/** Картка без переписки (запис 151): чиї чати схожі на цю людину. Звʼязати - одне натискання, розʼєднати можна в «Обʼєднані картки» */
export function ChatMatches({ clientId, empty, onLinked }: { clientId: string; empty: React.ReactNode; onLinked: () => void }) {
  const me = useMe();
  const tabs = useTabs();
  const can = canDo(me, "clients", "edit");
  const { data, reload } = useData<Match[]>(can ? `/api/clients/${clientId}/matches` : null);
  const [busy, setBusy] = useState(false);
  if (!data?.length) return can && !data ? <Empty>Завантаження…</Empty> : <>{empty}</>;
  async function link(m: Match) {
    setBusy(true);
    try { await api(`/api/clients/${clientId}/merge`, { body: { otherClientId: m.clientId, reason: m.reason } }); toast("Переписку звʼязано з цією карткою"); onLinked(); }
    catch (e) { toast((e as ApiError).message, true); }
    setBusy(false);
  }
  async function dismiss(m: Match) {
    setBusy(true);
    try { await api(`/api/duplicates/${m.id}/dismiss`, { method: "POST" }); reload(); } catch (e) { toast((e as ApiError).message, true); }
    setBusy(false);
  }
  return (
    <div className="matches">
      <h3>Схоже, це переписка цієї людини</h3>
      {data.map((m) => (
        <div key={m.id} className="match">
          <Avatar name={m.name} src={m.avatarUrl} size="sm" />
          <div className="match-body">
            <button className="link-btn dup-name" onClick={() => tabs.open(m.clientId, m.name)}><b>{m.name}</b></button>
            <div className="small muted match-where">
              {m.platform && <><PlatformIcon platform={m.platform} size={14} /> {PLATFORM[m.platform]?.name ?? m.platform} · {m.account}{m.username ? ` · @${m.username}` : ""}</>}
              {m.lastAt && <> · {dateTime(m.lastAt)}</>}
            </div>
            {m.lastText && <div className="small ellipsis">{m.lastText}</div>}
            <div className="small muted">{m.reason}</div>
          </div>
          <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => link(m)}>Звʼязати</button>
          <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => dismiss(m)}>Інша людина</button>
        </div>
      ))}
    </div>
  );
}
