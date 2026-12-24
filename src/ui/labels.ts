/** Підписи українською для кодів системи */
export const INQUIRY: Record<string, string> = {
  ad_cold: "Холодна реклама", ad_retarget: "Ретаргет", ad_lookalike: "Схожа аудиторія", ad_other: "Реклама",
  subscription: "Підписка", organic: "Органіка", repeat: "Повторне", site: "Сайт", lead_form: "Лід-форма", comment: "Коментар", outbound: "Менеджер написав першим", threads: "Threads",
  call: "Дзвінок", referral: "Рекомендація", b2b: "B2B",
};
export const INQUIRY_COLOR: Record<string, string> = {
  ad_cold: "#2563eb", ad_retarget: "#7c3aed", ad_lookalike: "#4f46e5", ad_other: "#6366f1",
  subscription: "#6a6a6a", organic: "#059669", repeat: "#db2777", site: "#b45309", lead_form: "#b45309", comment: "#FF8336", outbound: "#475569", threads: "#111827",
  call: "#0f766e", referral: "#0891b2", b2b: "#222222",
};
type PlatformIconName = "instagram" | "facebook" | "phone" | "send" | "mail" | "globe" | "note";
export const PLATFORM: Record<string, { name: string; icon: PlatformIconName; color: string }> = {
  instagram: { name: "Instagram", icon: "instagram", color: "#d62976" },
  messenger: { name: "Messenger", icon: "facebook", color: "#0866ff" },
  whatsapp: { name: "WhatsApp", icon: "phone", color: "#128c4a" },
  telegram: { name: "Telegram", icon: "send", color: "#1c86b8" },
  email: { name: "Пошта", icon: "mail", color: "#6a6a6a" },
  site: { name: "Сайт", icon: "globe", color: "#b45309" },
  lead_form: { name: "Лід-форма", icon: "note", color: "#b45309" },
  phone: { name: "Телефон", icon: "phone", color: "#0f766e" },
  manual: { name: "Вручну", icon: "note", color: "#6a6a6a" },
};
export const SECTION: Record<string, string> = {
  chats: "Переписка (Створення - писати клієнтам)", clients: "Клієнти", deals: "Угоди", departures: "Виїзди", bookings: "Броні", payments: "Оплати",
  documents: "Документи", tasks: "Задачі", analytics: "Аналітика", mailings: "Розсилки", automations: "Автоматизації",
  settings: "Налаштування", users: "Користувачі",
};
export const ACTION: Record<string, string> = { view: "Перегляд", create: "Створення", edit: "Зміна", delete: "Видалення", export: "Вивантаження" };
export const SENSITIVE: Record<string, string> = { passport: "Паспорти", contacts: "Телефони й email", payments: "Оплати", health: "Здоровʼя" };
export const SCOPE: Record<string, string> = { all: "Усі записи", own: "Лише свої", pipelines: "Лише свої воронки" };
export const PRIORITY: Record<string, string> = { high: "Терміново", medium: "Увага", low: "Порада" };
