"use client";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { Permissions, Section, Action } from "../lib/permissions";
import { api } from "./api";
import { Avatar, Icon, Toaster } from "./components";

export type Me = { id: string; fullName: string; roleCode: string; permissions: Permissions };
const MeCtx = createContext<Me | null>(null);
export const useMe = () => useContext(MeCtx)!;
export const canDo = (me: Me, s: Section, a: Action = "view") => me.permissions.sections[s]?.includes(a) ?? false;

const NAV: { href: string; label: string; icon: Parameters<typeof Icon>[0]["name"]; section: Section; badge?: "chats" | "tasks" | "problems" }[] = [
  { href: "/chats", label: "Чати", icon: "chat", section: "chats", badge: "chats" },
  { href: "/deals", label: "Угоди", icon: "board", section: "deals" },
  { href: "/clients", label: "Клієнти", icon: "users", section: "clients" },
  { href: "/tasks", label: "Задачі", icon: "check", section: "tasks", badge: "tasks" },
  { href: "/departures", label: "Виїзди", icon: "map", section: "departures" },
  { href: "/analytics", label: "Аналітика", icon: "chart", section: "analytics" },
  { href: "/problems", label: "Проблеми", icon: "alert", section: "settings", badge: "problems" },
  { href: "/admin/users", label: "Користувачі", icon: "shield", section: "users" },
  { href: "/admin/integrations", label: "Інтеграції", icon: "link", section: "settings" },
];

export function Shell({ user, children }: { user: Me; children: ReactNode }) {
  const path = usePathname();
  const [badges, setBadges] = useState<Record<string, number>>({});
  useEffect(() => {
    let alive = true;
    const load = () => api("/api/badges").then((b) => alive && setBadges(b)).catch(() => {});
    load();
    const t = setInterval(load, 15000);
    return () => { alive = false; clearInterval(t); };
  }, []);

  async function logout() {
    await api("/api/auth/logout", { method: "POST", body: {} }).catch(() => {});
    location.href = "/login";
  }

  return (
    <MeCtx.Provider value={user}>
      <div className="app">
        <aside className="sidebar">
          <div className="brand"><span className="brand-mark">21°</span>21° WAY CRM</div>
          {NAV.filter((n) => canDo(user, n.section)).map((n) => {
            const count = n.badge ? badges[n.badge] ?? 0 : 0;
            return (
              <Link key={n.href} href={n.href} className={`nav-item ${path.startsWith(n.href) ? "active" : ""}`}>
                <Icon name={n.icon} />{n.label}
                {count > 0 && <span className="count">{count > 99 ? "99+" : count}</span>}
              </Link>
            );
          })}
          <div className="sidebar-foot">
            <div className="me">
              <Avatar name={user.fullName} size="sm" />
              <div style={{ minWidth: 0, flex: 1 }}><div className="ellipsis" style={{ fontWeight: 600 }}>{user.fullName}</div></div>
              <button className="icon-btn" onClick={logout} title="Вийти" aria-label="Вийти"><Icon name="logout" size={16} /></button>
            </div>
          </div>
        </aside>
        <main className="main">{children}</main>
      </div>
      <Toaster />
    </MeCtx.Provider>
  );
}
