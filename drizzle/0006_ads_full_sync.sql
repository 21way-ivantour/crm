ALTER TABLE "ad_catalog" ADD COLUMN "platform" text;--> statement-breakpoint
ALTER TABLE "ad_catalog" ADD COLUMN "status" text;--> statement-breakpoint
ALTER TABLE "ad_catalog" ADD COLUMN "ad_account_id" text;--> statement-breakpoint
ALTER TABLE "ad_catalog" ADD COLUMN "ad_account_name" text;--> statement-breakpoint
ALTER TABLE "ad_catalog" ADD COLUMN "ig_media_id" text;--> statement-breakpoint
ALTER TABLE "ad_catalog" ADD COLUMN "object_story_id" text;--> statement-breakpoint
ALTER TABLE "ad_catalog" ADD COLUMN "permalink" text;--> statement-breakpoint
ALTER TABLE "ad_catalog" ADD COLUMN "shortcode" text;--> statement-breakpoint
ALTER TABLE "ad_catalog" ADD COLUMN "thumbnail_url" text;--> statement-breakpoint
ALTER TABLE "ad_catalog" ADD COLUMN "metrics" jsonb;--> statement-breakpoint
ALTER TABLE "ad_catalog" ADD COLUMN "synced_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "ad_catalog_ig_media_idx" ON "ad_catalog" USING btree ("ig_media_id");--> statement-breakpoint
CREATE INDEX "ad_catalog_shortcode_idx" ON "ad_catalog" USING btree ("shortcode");--> statement-breakpoint
-- Запис 57-58: вантажимо все без відбору - повна догрузка всіх розмов (дублікати відсіює імпорт) і повний список чатів кожного акаунта
UPDATE "conversations" SET "history_synced_at" = NULL, "history_attempts" = 0
  WHERE "external_id" NOT LIKE 'comments:%' AND "external_id" NOT LIKE 'lead:%'
  AND "channel_account_id" IN (SELECT "id" FROM "channel_accounts" WHERE "provider" IN ('zernio','unipile'));--> statement-breakpoint
INSERT INTO "sync_jobs" ("channel_account_id")
  SELECT "id" FROM "channel_accounts" WHERE "provider" IN ('zernio','unipile')
  AND "id" NOT IN (SELECT "channel_account_id" FROM "sync_jobs" WHERE "status" IN ('queued','running'));
