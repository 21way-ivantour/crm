CREATE TABLE "sync_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel_account_id" uuid NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"cursor" text,
	"chats_found" integer DEFAULT 0 NOT NULL,
	"error" text,
	"started_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "history_synced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "history_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "sync_jobs" ADD CONSTRAINT "sync_jobs_channel_account_id_channel_accounts_id_fk" FOREIGN KEY ("channel_account_id") REFERENCES "public"."channel_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sync_jobs" ADD CONSTRAINT "sync_jobs_started_by_user_id_users_id_fk" FOREIGN KEY ("started_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sync_jobs_status_idx" ON "sync_jobs" USING btree ("status");--> statement-breakpoint
-- Запис 37: вкладення з месенджерів більше не завантажуються в сховище CRM - показуються на льоту у посередника
UPDATE "attachments" SET "status" = 'remote' WHERE "message_id" IS NOT NULL AND "doc_type" IS NULL AND "status" IN ('pending', 'failed');
--> statement-breakpoint
-- Розмови, створені до цього оновлення: догрузити історію і перевірити рекламу лише для свіжих (30 днів), решту позначити як перевірені
UPDATE "conversations" SET "history_synced_at" = now() WHERE "last_message_at" < now() - interval '30 days' OR "external_id" LIKE 'comments:%' OR "external_id" LIKE 'lead:%';
