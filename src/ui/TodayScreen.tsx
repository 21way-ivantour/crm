"use client";
import { useState, type ReactNode } from "react";
import type { TodayData, TodayKey, TodayRow, TodayTask } from "../domain/today";
import { api, ApiError } from "./api";
import { Avatar, Empty, Icon, PlatformIcon, toast } from "./components";
import { num, timeShort } from "./format";
import { canDo, useMe, useTabs } from "./Shell";
import { StarredList } from "./Stars";
import { TaskModal, type Task } from "./TaskModal";
import type { UserLite } from "./types";
import { useData, useRef0, useStored } from "./useData";

const PAGE = 50;
const LISTS: { key: "asked" | "offered"; title: string; empty: string }[] = [
  { key: "asked", title: "Чекають відповіді", empty: "Усім відповіли" },
  { key: "offered", title: "Отримали ціну або дати й замовкли", empty: "Нікому нагадувати" },
];

/** «Сьогодні» (запис 133): перша сторінка менеджера - кому відповісти, кому нагадати, які задачі */
export function TodayScreen() {
  const me = useMe();
  const tabs = useTabs();
  const users = useRef0<UserLite[]>("/api/users");
  const [who, setWho] = useStored<"all" | "mine">("crm.today.who", "all");
  const [limits, setLimits] = useState<Partial<Record<TodayKey, number>>>({});
  const qs = new URLSearchParams({ who, ...Object.fromEntries(Object.entries(limits).map(([k, v]) => [k, String(v)])) });
  const { data, reload, setData } = useData<TodayData>(`/api/today?${qs}`, 15000, { keep: true });
  const canEdit = canDo(me, "deals", "edit");
  const [edit, setEdit] = useState<Task | null>(null);
  const userName = (id: string | null) => users?.find((u) => u.id === id)?.fullName ?? null;
  const more = (k: TodayKey) => setLimits({ ...limits, [k]: (limits[k] ?? PAGE) + PAGE });

  /** Рядок зникає одразу; якщо сервер відмовив - список перечитується */
  async function act(key: "asked" | "offered", r: TodayRow, body: object, done: string) {
    if (data) setData({ ...data, [key]: { total: data[key].total - 1, rows: data[key].rows.filter((x) => x.dealId !== r.dealId) } });
    try { await api(`/api/deals/${r.dealId}/today`, { body }); toast(done); }
    catch (e) { toast((e as ApiError).message, true); }
    reload();
  }
  async function take(r: TodayRow) {
    try { await api(`/api/deals/${r.dealId}`, { method: "PATCH", body: { patch: { responsibleUserId: me.id }, expected: { responsibleUserId: null } } }); }
    catch (e) { toast((e as ApiError).message, true); }
    reload();
  }
  async function closeTask(t: TodayTask) {
    if (data) setData({ ...data, tasks: { total: data.tasks.total - 1, rows: data.tasks.rows.filter((x) => x.id !== t.id) } });
    try { await api(`/api/tasks/${t.id}`, { method: "PATCH", body: { status: "done" } }); toast("Виконано"); }
    catch (e) { toast((e as ApiError).message, true); }
    reload();
  }

  const section = (k: TodayKey, title: string, total: number, shown: number, empty: string, rows: ReactNode) => (
    <section key={k} className="card today-list">
      <header><h2>{title}</h2><span className="col-count">{num(total)}</span></header>
      {total === 0 ? <div className="today-none">{empty}</div> : rows}
      {shown < total && <button className="btn btn-sm btn-ghost today-more" onClick={() => more(k)}>Ще {num(Math.min(PAGE, total - shown))}</button>}
    </section>
  );

  return (
    <div className="page">
      <div className="page-head">
        <h1>Сьогодні</h1>
        {me.permissions.scope !== "own" && (
          <div className="seg">
            <button className={who === "all" ? "on" : ""} onClick={() => setWho("all")}>Усі</button>
            <button className={who === "mine" ? "on" : ""} onClick={() => setWho("mine")}>Мої</button>
          </div>
        )}
      </div>
      {!data ? <div className="muted">Завантаження…</div> : (
        <>
          <StarredList />
          {LISTS.map(({ key, title, empty }) => section(key, title, data[key].total, data[key].rows.length, empty, data[key].rows.map((r) => (
            <div key={r.dealId} className="today-row" onClick={() => tabs.open(r.clientId, r.name, { deal: r.dealId })}>
              <Avatar name={r.name} src={r.avatar} size="sm" />
              <div className="today-who">
                <a className="today-name ellipsis" href={`/clients/${r.clientId}?deal=${r.dealId}`} onClick={(e) => { e.preventDefault(); e.stopPropagation(); tabs.open(r.clientId, r.name, { deal: r.dealId }); }}>{r.name}</a>
                <div className="small muted ellipsis">{r.departure ?? r.direction ?? r.stage}</div>
              </div>
              <div className="today-text">
                <span>{r.dir === "out" ? "Ви: " : ""}{r.text ?? ""}</span>
              </div>
              <div className="today-when small muted">
                {r.platform && <PlatformIcon platform={r.platform} />}{timeShort(r.at)}
              </div>
              <div className="today-user" onClick={(e) => e.stopPropagation()}>
                {userName(r.responsibleUserId) ? <Avatar name={userName(r.responsibleUserId)} size="xs" /> : canEdit && <button className="btn btn-xs" onClick={() => take(r)}>Беру</button>}
              </div>
              {canEdit && (
                <div className="today-acts" onClick={(e) => e.stopPropagation()}>
                  {key === "asked" ? <button className="btn btn-xs btn-ghost" onClick={() => act(key, r, { noReply: true }, "Прибрано зі списку")}>Відповідь не потрібна</button> : canDo(me, "tasks", "edit") && (
                    <>
                      <button className="btn btn-xs btn-ghost" onClick={() => act(key, r, { remindInDays: 1 }, "Задача на завтра")}>Завтра</button>
                      <button className="btn btn-xs btn-ghost" onClick={() => act(key, r, { remindInDays: 7 }, "Задача через тиждень")}>Через тиждень</button>
                    </>
                  )}
                </div>
              )}
            </div>
          ))))}
          {canDo(me, "tasks") && section("tasks", "Задачі", data.tasks.total, data.tasks.rows.length, "Задач на сьогодні немає", data.tasks.rows.map((t) => (
            <div key={t.id} className={`today-row task ${t.clientId ? "" : "plain"}`} onClick={t.clientId ? () => tabs.open(t.clientId!, t.clientName ?? undefined, t.dealId ? { deal: t.dealId } : undefined) : undefined}>
              <button className="check" disabled={!canDo(me, "tasks", "edit")} aria-label="Виконано" title="Виконано" onClick={(e) => { e.stopPropagation(); closeTask(t); }}><Icon name="check" size={14} stroke={2.4} /></button>
              <div className="today-text"><b>{t.title}</b>{t.clientName && !t.title.includes(t.clientName) && <span className="muted">{t.clientName}</span>}</div>
              <div className={`today-when small ${t.dueAt && +new Date(t.dueAt) < Date.now() - 86400_000 ? "late" : "muted"}`}>{timeShort(t.dueAt)}</div>
              <div className="today-user">{userName(t.assigneeUserId) && <Avatar name={userName(t.assigneeUserId)} size="xs" />}</div>
              {canDo(me, "tasks", "edit") && <button className="btn btn-xs" onClick={(e) => { e.stopPropagation(); setEdit({ ...t, status: "open", kind: "manual", completedAt: null }); }}><Icon name="pencil" size={12} /> Змінити</button>}
            </div>
          )))}
          {edit && <TaskModal task={edit} onClose={() => setEdit(null)} onDone={() => { setEdit(null); reload(); }} />}
          {!data.asked.total && !data.offered.total && !data.tasks.total && <Empty>На сьогодні все зроблено</Empty>}
        </>
      )}
    </div>
  );
}
