"use client";
import dynamic from "next/dynamic";
import { Component, memo, useState, type ComponentType, type ReactNode } from "react";
import { ActiveCtx } from "./active";
import { Empty } from "./components";
import { cardOf, visit, type Kept } from "./kept";

/**
 * Екрани, що пам'ятають своє місце (запис 137): відкритий раз розділ чи картка не знищується під час переходу, а ховається.
 * Повернулись - та сама прокрутка, фільтри, пошук, розгорнуті блоки й недописане повідомлення; дані тихо оновлюються.
 * Сторінки в src/app/(app) лишились для адрес, малює їх цей компонент.
 */
const loading = () => <div className="page muted">Завантаження…</div>;
const SECTIONS: Record<string, ComponentType> = {
  "/today": dynamic(() => import("./TodayScreen").then((m) => m.TodayScreen), { loading }),
  "/dashboard": dynamic(() => import("./DashboardScreen").then((m) => m.DashboardScreen), { loading }),
  "/deals": dynamic(() => import("./DealsBoard").then((m) => m.DealsBoard), { loading }),
  "/clients": dynamic(() => import("./ClientsList").then((m) => m.ClientsList), { loading }),
  "/clusters": dynamic(() => import("./ClustersScreen").then((m) => m.ClustersScreen), { loading }),
  "/tasks": dynamic(() => import("./TasksScreen").then((m) => m.TasksScreen), { loading }),
  "/departures": dynamic(() => import("./DeparturesScreen").then((m) => m.DeparturesScreen), { loading }),
  "/analytics": dynamic(() => import("./AnalyticsScreen").then((m) => m.AnalyticsScreen), { loading }),
  "/problems": dynamic(() => import("./ProblemsScreen").then((m) => m.ProblemsScreen), { loading }),
  "/admin/users": dynamic(() => import("./UsersScreen").then((m) => m.UsersScreen), { loading }),
  "/admin/integrations": dynamic(() => import("./IntegrationsScreen").then((m) => m.IntegrationsScreen), { loading }),
};
const Client = dynamic(() => import("./ClientWorkspace").then((m) => m.ClientWorkspace), { loading });
const Departure = dynamic(() => import("./DepartureScreen").then((m) => m.DepartureScreen), { loading });

export const isScreen = (path: string) => path in SECTIONS || cardOf(path) !== null;

/** openIds - відкриті вкладки клієнтів: закрита вкладка забуває своє місце */
export const Screens = memo(function Screens({ path, deal, openIds }: { path: string; deal: string | null; openIds: string }) {
  const [kept, setKept] = useState<Kept[]>(() => visit([], path));
  const open = new Set(openIds.split(","));
  const alive = (x: Kept) => { const c = cardOf(x.path); return x.path === path || c?.kind !== "clients" || open.has(c.id); };
  let list = kept;
  const top = kept.reduce<Kept | null>((a, x) => (!a || x.seen > a.seen ? x : a), null);
  if (top?.path !== path || !kept.every(alive)) { list = visit(kept.filter(alive), path); setKept(list); }
  return <>{list.map((x) => <Frame key={x.path} path={x.path} active={x.path === path} deal={x.path === path ? deal : null} />)}</>;
});

const Frame = memo(function Frame({ path, active, deal }: { path: string; active: boolean; deal: string | null }) {
  const Section = SECTIONS[path];
  const card = cardOf(path);
  return (
    <div className={`screen ${active ? "" : "off"}`} inert={!active}>
      <ActiveCtx.Provider value={active}>
        <Guard>
          {Section ? <Section /> : card?.kind === "clients" ? <Client id={card.id} deal={deal} /> : card ? <Departure id={card.id} /> : null}
        </Guard>
      </ActiveCtx.Provider>
    </div>
  );
});

/** Помилка одного екрана не кладе решту */
class Guard extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (!this.state.failed) return this.props.children;
    return <div className="page"><Empty><div style={{ marginBottom: 12 }}>Екран не відкрився</div><button className="btn" onClick={() => location.reload()}>Оновити сторінку</button></Empty></div>;
  }
}
