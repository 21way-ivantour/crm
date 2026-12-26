/**
 * Запити до посередників, які потрібні під час обробки подій і догрузки історії.
 * Зібрані в один обʼєкт, щоб у тестах їх можна було підмінити без мережі.
 */
import { zernioAdDaily, zernioAdLive, zernioInsights, zernioInsightsDaily, zernioConversationCard, zernioListAds, zernioListConversations, zernioListMessages } from "./send";
import { googleSheetXlsx } from "./googleSheet";
import { eurRate } from "./rates";
import { unipileChatInfo, unipileListChats, unipileListMessages, type ChatInfo } from "./unipileApi";

export const remote = {
  zernioCard: zernioConversationCard,
  zernioMessages: zernioListMessages,
  zernioConversations: zernioListConversations,
  zernioAds: zernioListAds,
  zernioAdDaily,
  zernioInsights,
  zernioInsightsDaily,
  zernioAdLive,
  googleSheet: googleSheetXlsx,
  eurRate,
  unipileChat: unipileChatInfo,
  unipileMessages: unipileListMessages,
  unipileChats: unipileListChats,
};
export const setRemote = (p: Partial<typeof remote>) => { Object.assign(remote, p); };

/** Кеш типу чатів Unipile на час роботи процесу (тип і співрозмовник чату не змінюються) */
const chatCache = new Map<string, { at: number; info: ChatInfo }>();
export async function cachedUnipileChat(accountId: string, chatId: string): Promise<ChatInfo> {
  const k = `${accountId}:${chatId}`;
  const hit = chatCache.get(k);
  if (hit && Date.now() - hit.at < 6 * 3600_000) return hit.info;
  const info = await remote.unipileChat(accountId, chatId);
  chatCache.set(k, { at: Date.now(), info });
  if (chatCache.size > 5000) chatCache.delete(chatCache.keys().next().value!);
  return info;
}
export const clearChatCache = () => chatCache.clear();
