CREATE TABLE "guide_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"guide_id" uuid NOT NULL,
	"client_id" uuid,
	"kind" text NOT NULL,
	"username" text,
	"external_id" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"meta" jsonb
);
--> statement-breakpoint
CREATE TABLE "guides" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"country" text NOT NULL,
	"slug" text NOT NULL,
	"title" text,
	"direction_id" uuid,
	"tag_id" uuid,
	"storage_key" text,
	"mime" text,
	"file_name" text,
	"size_bytes" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "guides_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "login_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid,
	"login" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"result" text NOT NULL,
	"ip" text,
	"user_agent" text
);
--> statement-breakpoint
CREATE TABLE "media_previews" (
	"key" text PRIMARY KEY NOT NULL,
	"storage_key" text,
	"mime" text,
	"size_bytes" integer,
	"status" text DEFAULT 'ok' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ad_catalog" ADD COLUMN "zernio_account_id" text;--> statement-breakpoint
ALTER TABLE "ad_spend_daily" ADD COLUMN "conversations" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "mismatch" text;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "mismatch" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "avatar_key" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "avatar_mime" text;--> statement-breakpoint
ALTER TABLE "guide_events" ADD CONSTRAINT "guide_events_guide_id_guides_id_fk" FOREIGN KEY ("guide_id") REFERENCES "public"."guides"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guide_events" ADD CONSTRAINT "guide_events_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guides" ADD CONSTRAINT "guides_direction_id_directions_id_fk" FOREIGN KEY ("direction_id") REFERENCES "public"."directions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guides" ADD CONSTRAINT "guides_tag_id_tags_id_fk" FOREIGN KEY ("tag_id") REFERENCES "public"."tags"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "login_events" ADD CONSTRAINT "login_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "guide_events_guide_idx" ON "guide_events" USING btree ("guide_id","at");--> statement-breakpoint
CREATE INDEX "guide_events_client_idx" ON "guide_events" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "login_events_user_idx" ON "login_events" USING btree ("user_id","at");--> statement-breakpoint
CREATE INDEX "login_events_at_idx" ON "login_events" USING btree ("at");--> statement-breakpoint
-- Запис 116: нові ролі-пресети. Права заповнює seed (маркер _reset), тут лише ролі, перенесення людей і прибирання старих ролей
INSERT INTO "roles" ("code", "name", "permissions", "is_system") VALUES
  ('sales_head', 'Керівник відділу продажу', '{"_reset":true}'::jsonb, true),
  ('marketer', 'Маркетолог', '{"_reset":true}'::jsonb, true),
  ('targetolog', 'Таргетолог', '{"_reset":true}'::jsonb, true),
  ('sales', 'Менеджер з продажу', '{"_reset":true}'::jsonb, true),
  ('booking', 'Booking-менеджер', '{"_reset":true}'::jsonb, true),
  ('retention', 'Retention-менеджер', '{"_reset":true}'::jsonb, true)
ON CONFLICT ("code") DO UPDATE SET "name" = EXCLUDED."name", "permissions" = '{"_reset":true}'::jsonb;--> statement-breakpoint
UPDATE "roles" SET "permissions" = '{"_reset":true}'::jsonb WHERE "code" = 'admin';--> statement-breakpoint
UPDATE "users" SET "role_id" = (SELECT "id" FROM "roles" WHERE "code" = 'sales_head') WHERE "role_id" IN (SELECT "id" FROM "roles" WHERE "code" = 'head');--> statement-breakpoint
UPDATE "users" SET "role_id" = (SELECT "id" FROM "roles" WHERE "code" = 'marketer') WHERE "role_id" IN (SELECT "id" FROM "roles" WHERE "code" = 'analyst');--> statement-breakpoint
UPDATE "users" SET "role_id" = (SELECT "id" FROM "roles" WHERE "code" = 'booking') WHERE "role_id" IN (SELECT "id" FROM "roles" WHERE "code" IN ('product', 'concierge'));--> statement-breakpoint
UPDATE "users" SET "role_id" = (SELECT "id" FROM "roles" WHERE "code" = 'sales') WHERE "role_id" IN (SELECT "id" FROM "roles" WHERE "code" = 'b2b_partner');--> statement-breakpoint
UPDATE "saved_views" SET "role_id" = NULL WHERE "role_id" IN (SELECT "id" FROM "roles" WHERE "code" IN ('head', 'analyst', 'product', 'concierge', 'b2b_partner'));--> statement-breakpoint
DELETE FROM "roles" WHERE "code" IN ('head', 'analyst', 'product', 'concierge', 'b2b_partner');
