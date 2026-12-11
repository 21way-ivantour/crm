CREATE TABLE "ad_spend_daily" (
	"ad_id" text NOT NULL,
	"day" date NOT NULL,
	"spend" numeric(12, 2) DEFAULT '0' NOT NULL,
	"impressions" integer DEFAULT 0 NOT NULL,
	"clicks" integer DEFAULT 0 NOT NULL,
	"reach" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ad_spend_daily_ad_id_day_pk" PRIMARY KEY("ad_id","day")
);
--> statement-breakpoint
ALTER TABLE "ad_catalog" ADD COLUMN "zernio_id" text;--> statement-breakpoint
ALTER TABLE "ad_catalog" ADD COLUMN "currency" text;--> statement-breakpoint
ALTER TABLE "ad_catalog" ADD COLUMN "daily_synced_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "ad_spend_day_idx" ON "ad_spend_daily" USING btree ("day");