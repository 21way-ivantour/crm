"use client";
/**
 * Люди з реклами (запис 151): клік на кампанію, групу, креатив, аудиторію чи джерело в «Маркетингу» відкриває тих, хто звідти прийшов.
 * Зліва люди, справа переписка лише для читання: непрочитані не знімаються, менеджери нічого не помічають.
 */
import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Avatar, Empty, Icon, PlatformIcon, SourcePill } from "./components";
import { dateTime, dayLabel, eur, minutes, timeShort } from "./format";
import { isComments, MsgView, type Conv, type FeedMsg } from "./Messages";
import { canDo, useMe, useTabs } from "./Shell";
import type { UserLite } from "./types";
import { useData, useRef0 } from "./useData";

type Person = {
  clientId: string; name: string; avatarUrl: string | null; at: string; type: string; ads: { id: string | null; name: string | null }[];
  touches: number; returning: boolean; isLead: boolean;
  dealId: string | null; dealTitle: string | null; stage: string | null; pipeline: string | null; dealStatus: string | null; lostReason: string | null;
  direction: string | null; responsible: string | null; qualified: boolean; advanceAt: string | null; revenue: number;
  conversationId: string | null; platform: string | null; account: string | null;
  sent: number; received: number; replyMinutes: number | null; lastText: string | null; lastOut: boolean | null; lastAt: string | null; waiting: boolean;
};
type Feed = { conversations: Conv[]; messages: FeedMsg[]; notes: { id: string; text: string; createdAt: string; authorUserId: string | null }[] };

const FILTERS: [string, string, (p: Person) => boolean][] = [
  ["all", "Усі люди", () => true],
  ["new", "Нові", (p) => !p.returning],
  ["back", "Повторні", (p) => p.returning],
  ["qual", "Кваліфіковані", (p) => p.qualified],
  ["paid", "З бронею", (p) => !!p.advanceAt],
  ["silent", "Ми не відповіли", (p) => p.received > 0 && p.sent === 0],
  // Від доби тиші: хто отримав відповідь щойно, ще не замовк
  ["quiet", "Замовкли після відповіді", (p) => p.dealStatus === "open" && !p.advanceAt && p.lastOut === true && !!p.lastAt && Date.now() - +new Date(p.lastAt) > 86400_000],
  ["lost", "Закриті", (p) => p.dealStatus === "lost"],
];

export function AdPeople({ url, group, title, thumb, permalink, facts, onBack }: {
  url: string; group: string; title: string; thumb?: ReactNode; permalink?: string | null; facts: [string, string][]; onBack: () => void;
}) {
  const { data, error } = useData<Person[]>(url);
  const [flt, setFlt] = useState("all");
  const [ad, setAd] = useState("");
  const [sel, setSel] = useState<string | null>(null);
  const ads = useMemo(() => {
    const m = new Map<string, { name: string; n: number }>();
    for (const p of data ?? []) for (const a of p.ads) if (a.id) m.set(a.id, { name: a.name ?? a.id, n: (m.get(a.id)?.n ?? 0) + 1 });
    return [...m.entries()].sort((a, b) => b[1].n - a[1].n);
  }, [data]);
  const byAd = useMemo(() => (data ?? []).filter((p) => !ad || p.ads.some((a) => a.id === ad)), [data, ad]);
  const list = useMemo(() => byAd.filter(FILTERS.find((f) => f[0] === flt)![2]), [byAd, flt]);
  const person = list.find((p) => p.clientId === sel) ?? list[0] ?? null;

  const box = useRef<HTMLDivElement>(null);
  function onKey(e: KeyboardEvent) {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const i = list.findIndex((p) => p.clientId === person?.clientId);
    const next = list[Math.max(0, Math.min(list.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))];
    if (!next) return;
    setSel(next.clientId);
    box.current?.querySelector<HTMLElement>(`[data-id="${next.clientId}"]`)?.focus();
  }

  return (
    <div className="card people">
      <div className="people-head">
        <button className="btn btn-sm" onClick={onBack}><Icon name="back" size={14} /> Назад</button>
        {thumb}
        <div style={{ minWidth: 0, flex: 1 }}>
          <div className="small muted">{group}</div>
          <h3 className="ellipsis" title={title}>{title}</h3>
        </div>
        {permalink && <a className="btn btn-sm" href={permalink} target="_blank" rel="noreferrer"><Icon name="external" size={14} /> Відкрити пост</a>}
      </div>
      <dl className="people-facts">{facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      <div className="people-bar">
        <div className="chips">
          {FILTERS.map(([k, t, f]) => {
            const n = byAd.filter(f).length;
            return k === "all" || n > 0 || flt === k ? <button key={k} className={`chip ${flt === k ? "active" : ""}`} aria-pressed={flt === k} onClick={() => setFlt(k)}>{t}<span className="chip-n">{n}</span></button> : null;
          })}
        </div>
        {ads.length > 1 && (
          <select className="select" value={ad} onChange={(e) => setAd(e.target.value)} aria-label="Креатив">
            <option value="">Усі креативи</option>
            {ads.map(([id, a]) => <option key={id} value={id}>{a.name} ({a.n})</option>)}
          </select>
        )}
      </div>
      {error ? <Empty>{error}</Empty> : !data ? <Empty>Завантаження…</Empty> : !list.length ? <Empty>{data.length ? "За цим відбором нікого немає" : "За цей період звідси ніхто не прийшов"}</Empty> : (
        <div className="people-split">
          <div className="people-list" role="listbox" aria-label="Люди" ref={box} onKeyDown={onKey}>
            {list.map((p) => <PersonRow key={p.clientId} p={p} on={p === person} showAd={ads.length > 1 && !ad} onPick={() => setSel(p.clientId)} />)}
          </div>
          {person && <Talk key={person.clientId} p={person} />}
        </div>
      )}
    </div>
  );
}

function PersonRow({ p, on, showAd, onPick }: { p: Person; on: boolean; showAd: boolean; onPick: () => void }) {
  const last = p.lastText?.replace(/\s+/g, " ").trim();
  return (
    <button className={`person ${on ? "on" : ""}`} role="option" aria-selected={on} data-id={p.clientId} onClick={onPick}>
      <Avatar name={p.name} src={p.avatarUrl} />
      <span className="person-body">
        <span className="person-line"><b className="ellipsis">{p.name}</b><span className="small muted nowrap" title={dateTime(p.at)}>{timeShort(p.at)}</span></span>
        <span className="person-line small">
          <span className="ellipsis">{p.stage ? <>{p.stage}{p.direction ? ` · ${p.direction}` : ""}</> : <span className="muted">Без угоди</span>}</span>
          {p.revenue > 0 ? <b className="nowrap" style={{ color: "var(--accent)" }}>{eur(p.revenue)}</b> : p.returning ? <span className="muted nowrap">повторно</span> : null}
        </span>
        {last && <span className="person-last small muted ellipsis">{p.lastOut ? "Ми: " : ""}{last}</span>}
        {showAd && p.ads.length > 0 && <span className="small muted ellipsis" title={p.ads.map((a) => a.name).join(", ")}>{p.ads.map((a) => a.name).join(", ")}</span>}
      </span>
    </button>
  );
}

/** Переписка людини: відкривається з моменту, коли вона прийшла з реклами */
function Talk({ p }: { p: Person }) {
  const me = useMe();
  const tabs = useTabs();
  const users = useRef0<UserLite[]>("/api/users");
  const { data: feed, error } = useData<Feed>(canDo(me, "chats", "view") ? `/api/clients/${p.clientId}/feed` : null);
  const convOf = useMemo(() => new Map((feed?.conversations ?? []).map((c) => [c.conversation.id, c])), [feed]);
  const userName = (id: string | null | undefined) => users?.find((u) => u.id === id)?.fullName ?? "Менеджер";
  const items = useMemo(() => [
    ...(feed?.messages ?? []).map((m) => ({ at: +new Date(m.sentAt), m, n: null })),
    ...(feed?.notes ?? []).map((n) => ({ at: +new Date(n.createdAt), m: null, n })),
  ].sort((a, b) => a.at - b.at), [feed]);
  // Відмітка «прийшов з реклами» перед першим повідомленням цього звернення
  const came = items.findIndex((x) => x.at >= +new Date(p.at) - 60_000);
  const list = useRef<HTMLDivElement>(null);
  const mark = useRef<HTMLDivElement>(null);
  useEffect(() => { if (mark.current && list.current) list.current.scrollTop = mark.current.offsetTop - list.current.offsetTop - 12; }, [items.length]);
  const adName = p.ads.map((a) => a.name).filter(Boolean).join(", ");
  const facts = [
    p.stage && `${p.pipeline ? `${p.pipeline}: ` : ""}${p.stage}`, p.dealStatus === "lost" && p.lostReason ? `причина: ${p.lostReason}` : null, p.direction, p.responsible,
    p.received ? (p.sent ? (p.replyMinutes != null ? `відповіли за ${minutes(p.replyMinutes)}` : null) : "ми не відповіли") : null,
    `від клієнта ${p.received}, від нас ${p.sent}`,
  ].filter(Boolean).join(" · ");
  let lastDay = "";
  return (
    <section className="talk" aria-label={`Переписка: ${p.name}`}>
      <div className="talk-head">
        <div style={{ minWidth: 0, flex: 1 }}>
          <div className="person-line" style={{ justifyContent: "flex-start", gap: 8 }}>
            <b className="ellipsis">{p.name}</b>
            {p.platform && <span className="small muted nowrap" style={{ display: "inline-flex", gap: 4, alignItems: "center" }}><PlatformIcon platform={p.platform} size={14} /> {p.account}</span>}
            <SourcePill type={p.type} />
          </div>
          <div className="small muted">{facts}</div>
        </div>
        <button className="btn btn-sm btn-primary" onClick={() => tabs.open(p.clientId, p.name, p.dealId ? { deal: p.dealId } : undefined)}>{p.dealId ? "Відкрити угоду" : "Відкрити картку"}</button>
      </div>
      <div className="messages" ref={list}>
        {!canDo(me, "chats", "view") ? <Empty>Немає доступу до переписки</Empty> : error ? <Empty>{error}</Empty> : !feed ? <Empty>Завантаження…</Empty> : !items.length ? <Empty>Повідомлень немає</Empty> : null}
        {items.map((x, i) => {
          const day = dayLabel(new Date(x.at));
          const sep = day !== lastDay ? <div className="day-sep">{day}</div> : null;
          lastDay = day;
          return (
            <Fragment key={x.m?.id ?? x.n!.id}>
              {sep}
              {i === came && <div className="sys join" ref={mark}>{p.isLead ? "Прийшов з реклами" : "Звернення"}{adName ? ` «${adName}»` : ""} · {dateTime(p.at)}</div>}
              {x.m ? <MsgView m={x.m} conv={convOf.get(x.m.conversationId)} showChannel={convOf.size > 1} author={x.m.direction === "out" && x.m.senderType === "user" ? userName(x.m.senderUserId) : null} onReplied={() => {}} readOnly />
                : <div className="note">{x.n!.text}<div className="msg-meta">Нотатка · {userName(x.n!.authorUserId)} · {dateTime(x.n!.createdAt)}</div></div>}
            </Fragment>
          );
        })}
      </div>
    </section>
  );
}
