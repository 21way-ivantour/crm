ALTER TABLE "guides" ADD COLUMN "keywords" text[];--> statement-breakpoint
UPDATE "guides" SET "keywords" = ARRAY[lower("country")] WHERE "keywords" IS NULL;
