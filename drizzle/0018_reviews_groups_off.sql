CREATE TABLE "client_review_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"review_id" uuid NOT NULL,
	"storage_key" text NOT NULL,
	"mime" text NOT NULL,
	"file_name" text,
	"size_bytes" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "client_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" uuid NOT NULL,
	"deal_id" uuid,
	"text" text,
	"author_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "client_review_files" ADD CONSTRAINT "client_review_files_review_id_client_reviews_id_fk" FOREIGN KEY ("review_id") REFERENCES "public"."client_reviews"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_reviews" ADD CONSTRAINT "client_reviews_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_reviews" ADD CONSTRAINT "client_reviews_deal_id_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_reviews" ADD CONSTRAINT "client_reviews_author_user_id_users_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "client_review_files_review_idx" ON "client_review_files" USING btree ("review_id");--> statement-breakpoint
CREATE INDEX "client_reviews_client_idx" ON "client_reviews" USING btree ("client_id","created_at");--> statement-breakpoint
-- Запис 96: групи прибрано з CRM - історію груп більше не догружаємо (дані в базі лишаються)
UPDATE "conversations" SET "history_synced_at" = coalesce("history_synced_at", now()) WHERE "kind" = 'group';
--> statement-breakpoint
-- Запис 90: причини відмови з Kommo - без префікса, щоб збігалися зі списком CRM
UPDATE "deals" SET "lost_reason" = substr("lost_reason", 8) WHERE "lost_reason" LIKE 'Kommo: %' AND "lost_reason" NOT IN ('Kommo: давно без руху', 'Kommo: закрито');
