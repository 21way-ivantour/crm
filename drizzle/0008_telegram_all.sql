ALTER TABLE "conversations" ADD COLUMN "is_channel" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Запис 61: Telegram - уся переписка без обмеження давності, угоди для всіх особистих чатів; повна повторна догрузка і свіжий список чатів
UPDATE "conversations" SET "history_synced_at" = NULL, "history_attempts" = 0
  WHERE "channel_account_id" IN (SELECT "id" FROM "channel_accounts" WHERE "provider" = 'unipile');--> statement-breakpoint
INSERT INTO "sync_jobs" ("channel_account_id")
  SELECT "id" FROM "channel_accounts" WHERE "provider" = 'unipile'
  AND "id" NOT IN (SELECT "channel_account_id" FROM "sync_jobs" WHERE "status" IN ('queued','running'));
