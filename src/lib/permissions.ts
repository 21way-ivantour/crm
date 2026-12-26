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
export const EXTRA = ["pipelines_setup", "task_templates", "exclude_contacts", "quick_replies"] as const;
export type Extra = (typeof EXTRA)[number];

/** Права, яких ця версія ще (або вже) не знає, пропускаємо: інакше після відкату версії ніхто б не зміг увійти */
const knownExtra = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v)
  ? Object.fromEntries(Object.entries(v).filter(([k]) => (EXTRA as readonly string[]).includes(k))) : v);

export const permissionsSchema = z.object({
  sections: z.partialRecord(z.enum(SECTIONS), z.array(z.enum(ACTIONS))),
  /** all - усі записи; own - де користувач відповідальний; pipelines - лише записи своїх воронок */
  scope: z.enum(["all", "own", "pipelines"]),
  /** Коди воронок або "*" */
  pipelines: z.union([z.literal("*"), z.array(z.string())]),
  /** ID наших акаунтів каналів або "*" */
  channels: z.union([z.literal("*"), z.array(z.string())]),
  sensitive: z.partialRecord(z.enum(SENSITIVE), z.boolean()),
  extra: z.preprocess(knownExtra, z.partialRecord(z.enum(EXTRA), z.boolean())).optional(),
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
  // Запис 116: якщо в ролі явно задано рядок «Переписка» - діє лише він (маркетолог читає, але не пише)
  if (p.sections.chats !== undefined) return p.sections.chats.includes(action === "edit" ? "create" : action) || p.sections.chats.includes(action);
  return p.sections.deals?.includes(action === "create" || action === "edit" ? "edit" : action) ?? false;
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

/**
 * Ролі за замовчуванням (запис 116, 19.12.2026). Це стартові пресети: адміністратор змінює їх галочками
 * на вкладці «Ролі» і створює свої, а окремій людині може дати особливі права.
 * «Переписка» (chats): view - читати, create - писати клієнтам.
 */
export const DEFAULT_ROLES: { code: string; name: string; permissions: Permissions }[] = [
  {
    code: "admin", name: "Адміністратор",
    permissions: { sections: allSections(all), scope: "all", pipelines: "*", channels: "*", sensitive: sens(true) },
  },
  {
    code: "sales_head", name: "Керівник відділу продажу",
    permissions: {
      sections: { ...allSections(all), settings: viewOnly, users: viewOnly, automations: viewOnly },
      scope: "all", pipelines: "*", channels: "*", sensitive: sens(true), extra: { task_templates: true, exclude_contacts: true, pipelines_setup: true, quick_replies: true },
    },
  },
  {
    code: "sales", name: "Менеджер з продажу",
    permissions: {
      // Бачить усі угоди, на дошці перемикає «Мої» / «Усі»; кластери - через «Клієнти» (перегляд і редагування)
      sections: { chats: work, clients: [...work, "export"], deals: work, departures: viewOnly, bookings: work, payments: work, documents: work, tasks: work },
      scope: "all", pipelines: "*", channels: "*", sensitive: { passport: true, contacts: true, payments: true, health: false }, extra: { exclude_contacts: true },
    },
  },
  {
    code: "booking", name: "Booking-менеджер",
    permissions: {
      sections: { chats: work, clients: work, deals: work, departures: work, bookings: all, payments: all, documents: all, tasks: work },
      scope: "all", pipelines: "*", channels: "*", sensitive: sens(true),
    },
  },
  {
    code: "retention", name: "Retention-менеджер",
    permissions: {
      sections: { chats: work, clients: [...work, "export"], deals: work, departures: viewOnly, bookings: viewOnly, payments: viewOnly, documents: viewOnly, tasks: work, mailings: work },
      scope: "all", pipelines: "*", channels: "*", sensitive: { passport: true, contacts: true, payments: true, health: false },
    },
  },
  {
    code: "marketer", name: "Маркетолог",
    permissions: {
      // Читає переписку і угоди, але не пише клієнтам; аналітика і кластери
      sections: { chats: viewOnly, analytics: ["view", "export"], deals: viewOnly, clients: ["view", "edit", "export"], departures: viewOnly, tasks: viewOnly },
      scope: "all", pipelines: "*", channels: "*", sensitive: { passport: true, contacts: true, payments: true, health: false },
    },
  },
  {
    code: "targetolog", name: "Таргетолог",
    permissions: {
      sections: { analytics: viewOnly },
      scope: "all", pipelines: "*", channels: [], sensitive: { passport: false, contacts: false, payments: false, health: false },
    },
  },
];
