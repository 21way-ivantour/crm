/** Підписи українською для кодів системи */
export const INQUIRY: Record<string, string> = {
  ad_cold: "Холодна реклама", ad_retarget: "Ретаргет", ad_lookalike: "Схожа аудиторія", ad_other: "Реклама",
  subscription: "Підписка", organic: "Органіка", repeat: "Повторне", site: "Сайт", lead_form: "Лід-форма", comment: "Коментар", outbound: "Менеджер написав першим",
  call: "Дзвінок", referral: "Рекомендація", b2b: "B2B",
};
export const INQUIRY_COLOR: Record<string, string> = {
  ad_cold: "#2563eb", ad_retarget: "#7c3aed", ad_lookalike: "#4f46e5", ad_other: "#6366f1",
  subscription: "#6a6a6a", organic: "#059669", repeat: "#db2777", site: "#b45309", lead_form: "#b45309", comment: "#e86e22", outbound: "#475569",
  call: "#0f766e", referral: "#0891b2", b2b: "#222222",
};
export const PLATFORM: Record<string, { name: string; short: string; color: string }> = {
  instagram: { name: "Instagram", short: "IG", color: "#d62976" },
  messenger: { name: "Messenger", short: "FB", color: "#0866ff" },
  whatsapp: { name: "WhatsApp", short: "WA", color: "#25d366" },
  telegram: { name: "Telegram", short: "TG", color: "#229ed9" },
  email: { name: "Пошта", short: "@", color: "#6a6a6a" },
  site: { name: "Сайт", short: "S", color: "#b45309" },
  lead_form: { name: "Лід-форма", short: "L", color: "#b45309" },
  phone: { name: "Телефон", short: "☎", color: "#0f766e" },
  manual: { name: "Вручну", short: "M", color: "#6a6a6a" },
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
