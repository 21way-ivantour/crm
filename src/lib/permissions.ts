/**
 * Права доступу. Роль задає набір прав, у картці користувача адміністратор може змінити окремі пункти.
 * 4 осі: розділи, дії в розділі, охоплення записів, чутливі поля (Концепція, розділ 21.3).
 */
import { z } from "zod";

export const SECTIONS = [
  "chats", "clients", "deals", "departures", "bookings", "payments", "documents",
  "tasks", "analytics", "mailings", "automations", "settings", "users",
] as const;
export type Section = (typeof SECTIONS)[number];

export const ACTIONS = ["view", "create", "edit", "delete", "export"] as const;
export type Action = (typeof ACTIONS)[number];

export const SENSITIVE = ["passport", "contacts", "payments", "health"] as const;
export type Sensitive = (typeof SENSITIVE)[number];

/** Окремі галочки в картці користувача (не прив'язані до розділу) */
export const EXTRA = ["pipelines_setup", "task_templates", "exclude_contacts"] as const;
export type Extra = (typeof EXTRA)[number];

export const permissionsSchema = z.object({
  sections: z.partialRecord(z.enum(SECTIONS), z.array(z.enum(ACTIONS))),
  /** all - усі записи; own - де користувач відповідальний; pipelines - лише записи своїх воронок */
  scope: z.enum(["all", "own", "pipelines"]),
  /** Коди воронок або "*" */
  pipelines: z.union([z.literal("*"), z.array(z.string())]),
  /** ID наших акаунтів каналів або "*" */
  channels: z.union([z.literal("*"), z.array(z.string())]),
  sensitive: z.partialRecord(z.enum(SENSITIVE), z.boolean()),
  extra: z.partialRecord(z.enum(EXTRA), z.boolean()).optional(),
});
export type Permissions = z.infer<typeof permissionsSchema>;
export const permissionsOverrideSchema = permissionsSchema.partial();

/** Індивідуальні права замінюють відповідні ключі ролі цілком */
export function effectivePermissions(role: Permissions, override?: Partial<Permissions> | null): Permissions {
  if (!override) return role;
  return {
    sections: override.sections ?? role.sections,
    scope: override.scope ?? role.scope,
    pipelines: override.pipelines ?? role.pipelines,
    channels: override.channels ?? role.channels,
    sensitive: { ...role.sensitive, ...(override.sensitive ?? {}) },
    extra: { ...(role.extra ?? {}), ...(override.extra ?? {}) },
  };
}

export function can(p: Permissions, section: Section, action: Action): boolean {
  if (section === "chats") return canChat(p, action);
  return p.sections[section]?.includes(action) ?? false;
}

/**
 * Розділу «Чати» більше немає (запис 26): переписка - частина угоди. Читати переписку може той, хто бачить угоди,
 * писати - той, хто може редагувати угоди. Старе право «Чати» в уже збережених ролях теж діє.
 */
export function canChat(p: Permissions, action: Action): boolean {
  const legacy = p.sections.chats?.includes(action) ?? false;
  const viaDeals = p.sections.deals?.includes(action === "create" || action === "edit" ? "edit" : action) ?? false;
  return legacy || viaDeals;
}

/** Адміністратор (повний доступ до користувачів) має всі окремі права */
export function canExtra(p: Permissions, k: Extra): boolean {
  return p.extra?.[k] === true || (p.sections.users?.includes("edit") ?? false);
}

export function canSee(p: Permissions, field: Sensitive): boolean {
  return p.sensitive[field] === true;
}

export function canUseChannel(p: Permissions, channelAccountId: string): boolean {
  return p.channels === "*" || p.channels.includes(channelAccountId);
}

export function canUsePipeline(p: Permissions, pipelineCode: string): boolean {
  return p.pipelines === "*" || p.pipelines.includes(pipelineCode);
}

/** Приховує чутливі поля клієнта, якщо немає права */
export function maskClient<T extends Record<string, unknown>>(p: Permissions, c: T): T {
  if (canSee(p, "contacts")) return c;
  const masked: Record<string, unknown> = { ...c };
  for (const k of ["primaryPhone", "primaryEmail", "phone", "email"]) {
    if (typeof masked[k] === "string") masked[k] = maskValue(masked[k] as string);
  }
  return masked as T;
}

function maskValue(v: string): string {
  return v.length <= 4 ? "••••" : v.slice(0, 3) + "•".repeat(Math.max(3, v.length - 5)) + v.slice(-2);
}

const all = [...ACTIONS];
const viewOnly: Action[] = ["view"];
const work: Action[] = ["view", "create", "edit"];
const allSections = (a: Action[]) => Object.fromEntries(SECTIONS.map((s) => [s, a])) as Permissions["sections"];
const sens = (v: boolean): Permissions["sensitive"] => ({ passport: v, contacts: v, payments: v, health: v });

/** Ролі за замовчуванням (Концепція, розділ 21.4). Адміністратор може їх змінювати. */
export const DEFAULT_ROLES: { code: string; name: string; permissions: Permissions }[] = [
  {
    code: "admin", name: "Адміністратор",
    permissions: { sections: allSections(all), scope: "all", pipelines: "*", channels: "*", sensitive: sens(true) },
  },
  {
    code: "head", name: "Керівник",
    permissions: {
      sections: { ...allSections(all), settings: viewOnly, users: viewOnly },
      scope: "all", pipelines: "*", channels: "*", sensitive: sens(true), extra: { task_templates: true },
    },
  },
  {
    code: "sales", name: "Менеджер продажів",
    permissions: {
      sections: { chats: work, clients: work, deals: work, departures: viewOnly, tasks: work, documents: viewOnly },
      scope: "all", pipelines: ["main", "retention", "individual"], channels: "*",
      sensitive: { passport: false, contacts: true, payments: false, health: false },
    },
  },
  {
    code: "booking", name: "Букінг",
    permissions: {
      sections: {
        chats: work, clients: work, deals: work, departures: viewOnly, bookings: all,
        payments: work, documents: work, tasks: work,
      },
      scope: "all", pipelines: "*", channels: "*", sensitive: sens(true),
    },
  },
  {
    code: "concierge", name: "Консьєрж",
    permissions: {
      sections: { chats: work, clients: work, deals: viewOnly, departures: viewOnly, bookings: viewOnly, documents: work, tasks: work },
      scope: "all", pipelines: "*", channels: "*",
      sensitive: { passport: true, contacts: true, payments: false, health: true },
    },
  },
  {
    code: "product", name: "Продакт-менеджер",
    permissions: {
      sections: { chats: work, clients: viewOnly, deals: viewOnly, departures: work, bookings: viewOnly, tasks: work },
      scope: "all", pipelines: "*", channels: "*",
      sensitive: { passport: false, contacts: true, payments: false, health: false },
    },
  },
  {
    code: "retention", name: "Ретеншн-менеджер",
    permissions: {
      sections: { chats: work, clients: work, deals: work, tasks: work, mailings: work },
      scope: "all", pipelines: ["retention"], channels: "*",
      sensitive: { passport: false, contacts: true, payments: false, health: false },
    },
  },
  {
    code: "analyst", name: "Аналітик",
    permissions: {
      sections: { analytics: ["view", "export"], deals: viewOnly, clients: viewOnly },
      scope: "all", pipelines: "*", channels: [],
      sensitive: { passport: false, contacts: false, payments: true, health: false },
    },
  },
  {
    code: "b2b_partner", name: "B2B-партнер",
    permissions: {
      sections: { deals: work, clients: viewOnly, tasks: work },
      scope: "own", pipelines: ["b2b"], channels: [],
      sensitive: { passport: false, contacts: true, payments: false, health: false },
    },
  },
];
