/** Нічна копія бази і файлів (запис 133): робить її контейнер backup (scripts/backup.sh), CRM показує стан і просить копію поза чергою */
import { sql } from "drizzle-orm";
import type { Executor } from "../db/client";
import { audit, type Actor } from "./audit";
import { loadState } from "./syncState";

export type BackupState = {
  okAt?: string | null; failedAt?: string | null; error?: string | null; running?: boolean; requestedAt?: string | null;
  dbBytes?: number; filesBytes?: number; deals?: number; messages?: number; seconds?: number;
};
export const BACKUP_DIR = process.env.BACKUP_DIR ?? "/app/backups";
/** Копія щоночі о 3:00; за 27 годин без нової - щось не так */
const STALE_MS = 27 * 3600_000;

export const backupState = (ex: Executor) => loadState<BackupState>(ex, "backup");

export async function requestBackup(ex: Executor, actor: Actor) {
  const patch = JSON.stringify({ requestedAt: new Date().toISOString() });
  await ex.execute(sql`insert into sync_state (key, data) values ('backup', ${patch}::jsonb) on conflict (key) do update set data = sync_state.data || ${patch}::jsonb, updated_at = now()`);
  await audit(ex, actor, "backup.request");
}

/** Текст для «Проблем» або null */
export function backupTrouble(st: BackupState, now = new Date()): string | null {
  if (st.failedAt) return `Нічна копія не зробилась: ${st.error ?? "невідома помилка"}`;
  if (!st.okAt) return st.running ? null : "Нічна копія ще жодного разу не робилась";
  if (+now - +new Date(st.okAt) > STALE_MS) return "Нічної копії немає більше доби";
  return null;
}
