ALTER TABLE "bookings" ADD COLUMN "role" text;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "account" text;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "payment_scheme" text;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "plan" jsonb;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "visa_submitted" text;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "visa_submitted_at" date;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "visa_received" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "visa_received_at" date;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "extra_days" text;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "accommodation" text;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "pay_method" text;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "contract_changes" text;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "first_contact_at" date;--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "passport_valid_until" date;