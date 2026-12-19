"use client";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import type { Permissions, Section, Action, Extra } from "../lib/permissions";
import { api } from "./api";
import { Avatar, DialogHost, Icon, Toaster } from "./components";

export type Me = { id: string; fullName: string; roleCode: string; permissions: Permissions };
const MeCtx = createContext<Me | null>(null);
export const useMe = () => useContext(MeCtx)!;
export const canDo = (me: Me, s: Section, a: Action = "view"): boolean => {
  // Переписка тепер у складі угод (запис 26); старе право «Чати» в збережених ролях теж діє
  if (s === "chats") {
    const c = me.permissions.sections.chats;
    if (c !== undefined) return c.includes(a === "edit" ? "create" : a) || c.includes(a);
    return me.permissions.sections.deals?.includes(a === "create" || a === "edit" ? "edit" : a) ?? false;
  }
  return me.permissions.sections[s]?.includes(a) ?? false;
};
export const isAdmin = (me: Me) => canDo(me, "users", "edit");
export const canExtra = (me: Me, k: Extra) => me.permissions.extra?.[k] === true || isAdmin(me);

const NAV: { href: string; label: string; icon: Parameters<typeof Icon>[0]["name"]; section: Section; badge?: "deals" | "tasks" | "problems" }[] = [
  { href: "/dashboard", label: "Головна", icon: "home", section: "analytics" },
  // Розділу «Чати» немає (запис 26): переписка - всередині угоди; значок на «Угодах» - угоди з непрочитаним
  { href: "/deals", label: "Угоди", icon: "board", section: "deals", badge: "deals" },
  { href: "/clients", label: "Клієнти", icon: "users", section: "clients" },
  { href: "/clusters", label: "Кластери", icon: "layers", section: "clients" },
  { href: "/tasks", label: "Задачі", icon: "check", section: "tasks", badge: "tasks" },
  { href: "/departures", label: "Виїзди", icon: "map", section: "departures" },
  { href: "/analytics", label: "Аналітика", icon: "chart", section: "analytics" },
  { href: "/problems", label: "Проблеми", icon: "alert", section: "settings", badge: "problems" },
  { href: "/admin/users", label: "Користувачі", icon: "shield", section: "users" },
  { href: "/admin/integrations", label: "Інтеграції", icon: "link", section: "settings" },
];

// ---------- Вкладки клієнтів (Журнал правок, запис 3): одна вкладка на клієнта, переживають оновлення сторінки ----------
type Tab = { id: string; name: string };
type TabsApi = { tabs: Tab[]; open: (id: string, name?: string, opts?: { deal?: string }) => void; openMany: (items: { id: string; name: string; deal?: string | null }[]) => void; close: (id: string) => void; closeAll: () => void; rename: (id: string, name: string) => void };
const TabsCtx = createContext<TabsApi | null>(null);
export const useTabs = () => useContext(TabsCtx)!;
const TABS_KEY = "crm.clientTabs";

function useClientTabs(): TabsApi {
  const router = useRouter();
  const path = usePathname();
  const [tabs, setTabs] = useState<Tab[]>([]);
  useEffect(() => { try { setTabs(JSON.parse(localStorage.getItem(TABS_KEY) ?? "[]")); } catch { /* порожньо */ } }, []);
  const save = (t: Tab[]) => { setTabs(t); localStorage.setItem(TABS_KEY, JSON.stringify(t)); };
  const open = useCallback((id: string, name?: string, opts?: { deal?: string }) => {
    setTabs((cur) => {
      const next = cur.some((t) => t.id === id) ? cur.map((t) => (t.id === id && name ? { ...t, name } : t)) : [...cur, { id, name: name ?? "Клієнт" }];
      localStorage.setItem(TABS_KEY, JSON.stringify(next));
      return next;
    });
    router.push(`/clients/${id}${opts?.deal ? `?deal=${opts.deal}` : ""}`);
  }, [router]);
  /** Кілька вкладок одразу (запис 51): відкриваються всі, активна - перша */
  const openMany = useCallback((items: { id: string; name: string; deal?: string | null }[]) => {
    if (!items.length) return;
    setTabs((cur) => {
      const next = [...cur];
      for (const it of items) if (!next.some((t) => t.id === it.id)) next.push({ id: it.id, name: it.name || "Клієнт" });
      localStorage.setItem(TABS_KEY, JSON.stringify(next));
      return next;
    });
    const f = items[0]!;
    router.push(`/clients/${f.id}${f.deal ? `?deal=${f.deal}` : ""}`);
  }, [router]);
  const close = (id: string) => {
    const idx = tabs.findIndex((t) => t.id === id);
    const next = tabs.filter((t) => t.id !== id);
    save(next);
    if (path === `/clients/${id}`) {
      const nb = next[idx] ?? next[idx - 1];
      router.push(nb ? `/clients/${nb.id}` : "/clients");
    }
  };
  /** Закрити всі вкладки (запис 86); якщо відкрита картка клієнта - повертаємось на «Угоди» */
  const closeAll = () => {
    save([]);
    if (path.startsWith("/clients/")) router.push("/deals");
  };
  const rename = useCallback((id: string, name: string) => {
    setTabs((cur) => {
      if (!cur.some((t) => t.id === id && t.name !== name)) return cur;
      const next = cur.map((t) => (t.id === id ? { ...t, name } : t));
      localStorage.setItem(TABS_KEY, JSON.stringify(next));
      return next;
    });
  }, []);
  return { tabs, open, openMany, close, closeAll, rename };
}

function TabsBar({ tabs }: { tabs: TabsApi }) {
  const path = usePathname();
  const router = useRouter();
  const [unread, setUnread] = useState<Record<string, number>>({});
  const ids = tabs.tabs.map((t) => t.id).join(",");
  useEffect(() => {
    if (!ids) return;
    let alive = true;
    const load = () => api<Record<string, number>>(`/api/clients/unread?ids=${ids}`).then((r) => alive && setUnread(r)).catch(() => {});
    load();
    const t = setInterval(() => { if (document.visibilityState === "visible") load(); }, 5000);
    return () => { alive = false; clearInterval(t); };
  }, [ids]);
  if (!tabs.tabs.length) return null;
  return (
    <div className="tabs-bar" role="tablist" aria-label="Відкриті клієнти">
      {tabs.tabs.map((t) => {
        const active = path === `/clients/${t.id}`;
        const n = unread[t.id] ?? 0;
        return (
          <div key={t.id} role="tab" aria-selected={active} className={`ctab ${active ? "active" : ""}`} onClick={() => router.push(`/clients/${t.id}`)}
            onAuxClick={(e) => { if (e.button === 1) tabs.close(t.id); }} title={t.name}>
            <span className="ellipsis">{t.name}</span>
            {n > 0 && <span className="unread" style={{ minWidth: 18, height: 18, fontSize: 10 }}>{n}</span>}
            <button className="x" aria-label={`Закрити вкладку ${t.name}`} onClick={(e) => { e.stopPropagation(); tabs.close(t.id); }}>×</button>
          </div>
        );
      })}
      {tabs.tabs.length > 1 && (
        <button className="ctab-close-all" onClick={tabs.closeAll} title="Закрити всі відкриті вкладки клієнтів">Закрити всі</button>
      )}
    </div>
  );
}

export function Shell({ user, children }: { user: Me; children: ReactNode }) {
  const path = usePathname();
  const tabs = useClientTabs();
  const [badges, setBadges] = useState<Record<string, number>>({});
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => { setCollapsed(localStorage.getItem("crm.sidebar") === "collapsed"); }, []);
  const toggle = () => { const v = !collapsed; setCollapsed(v); localStorage.setItem("crm.sidebar", v ? "collapsed" : "open"); };
  useEffect(() => {
    let alive = true;
    const load = () => api("/api/badges").then((b) => alive && setBadges(b)).catch(() => {});
    load();
    const t = setInterval(() => { if (document.visibilityState === "visible") load(); }, 10000);
    return () => { alive = false; clearInterval(t); };
  }, []);

  async function logout() {
    await api("/api/auth/logout", { method: "POST", body: {} }).catch(() => {});
    location.href = "/login";
  }

  return (
    <MeCtx.Provider value={user}>
      <TabsCtx.Provider value={tabs}>
        <div className={`app ${collapsed ? "collapsed" : ""}`}>
          <aside className="sidebar">
            <div className="brand">
              <img src="/logo.svg" alt="21° WAY" className="brand-logo" style={{ objectFit: "contain" }} />
              <button className="icon-btn collapse-btn" onClick={toggle} title={collapsed ? "Розгорнути меню" : "Згорнути меню"} aria-label={collapsed ? "Розгорнути меню" : "Згорнути меню"}>
                <Icon name={collapsed ? "chevronRight" : "back"} size={16} />
              </button>
            </div>
            {NAV.filter((n) => canDo(user, n.section)).map((n) => {
              const count = n.badge ? badges[n.badge] ?? 0 : 0;
              return (
                <Link key={n.href} href={n.href} className={`nav-item ${path.startsWith(n.href) ? "active" : ""}`} title={collapsed ? n.label : undefined}>
                  <Icon name={n.icon} /><span className="nav-label">{n.label}</span>
                  {count > 0 && <span className="count">{count > 99 ? "99+" : count}</span>}
                </Link>
              );
            })}
            <div className="sidebar-foot">
              <div className="me">
                <Avatar name={user.fullName} size="sm" />
                <div className="me-name" style={{ minWidth: 0, flex: 1 }}><div className="ellipsis" style={{ fontWeight: 600 }}>{user.fullName}</div></div>
                <button className="icon-btn" onClick={logout} title="Вийти" aria-label="Вийти"><Icon name="logout" size={16} /></button>
              </div>
            </div>
          </aside>
          <div className="main-col">
            <TabsBar tabs={tabs} />
            <main className="main">{children}</main>
          </div>
          {/* Телефон: меню знизу екрана (бокове меню на вузькому екрані сховане) */}
          <nav className="mobile-nav" aria-label="Меню">
            {NAV.filter((n) => canDo(user, n.section)).map((n) => {
              const count = n.badge ? badges[n.badge] ?? 0 : 0;
              return (
                <Link key={n.href} href={n.href} className={`mobile-nav-item ${path.startsWith(n.href) ? "active" : ""}`}>
                  <Icon name={n.icon} size={20} /><span>{n.label}</span>
                  {count > 0 && <span className="count">{count > 99 ? "99+" : count}</span>}
                </Link>
              );
            })}
          </nav>
        </div>
        <Toaster />
        <DialogHost />
      </TabsCtx.Provider>
    </MeCtx.Provider>
  );
}
