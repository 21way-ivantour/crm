ALTER TYPE "public"."inquiry_type" ADD VALUE 'comment';--> statement-breakpoint
ALTER TYPE "public"."inquiry_type" ADD VALUE 'outbound';--> statement-breakpoint
CREATE TABLE "presence" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"deal_id" uuid,
	"client_id" uuid,
	"typing" boolean DEFAULT false NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "channel_identities" ADD COLUMN "avatar_url" text;--> statement-breakpoint
ALTER TABLE "channel_identities" ADD COLUMN "profile_fetched_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "customer_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "avatar_url" text;--> statement-breakpoint
ALTER TABLE "deals" ADD COLUMN "advance_paid_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "deals" ADD COLUMN "advance_amount_eur" numeric(12, 2);--> statement-breakpoint
ALTER TABLE "directions" ADD COLUMN "review_delay_days" integer DEFAULT 3 NOT NULL;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "meta" jsonb;--> statement-breakpoint
ALTER TABLE "presence" ADD CONSTRAINT "presence_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
UPDATE "clients" c SET "customer_since" = sub.at FROM (SELECT client_id, min(coalesce(closed_at, updated_at)) AS at FROM deals WHERE status = 'won' AND deleted_at IS NULL GROUP BY client_id) sub WHERE sub.client_id = c.id AND c.customer_since IS NULL;--> statement-breakpoint
UPDATE "directions" SET "review_delay_days" = 5 WHERE code LIKE 'japan%' OR code IN ('new_zealand', 'peru', 'mauritius', 'south_africa');--> statement-breakpoint
UPDATE "directions" SET "review_delay_days" = 2 WHERE code LIKE 'iceland%' OR code IN ('madeira', 'azores', 'madeira_azores', 'norway', 'ireland', 'georgia_ski', 'balearic_yacht');
