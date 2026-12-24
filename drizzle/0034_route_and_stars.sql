CREATE TABLE "client_stars" (
	"user_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "client_stars_user_id_client_id_pk" PRIMARY KEY("user_id","client_id")
);
--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "fly_from" text;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "route" text;--> statement-breakpoint
ALTER TABLE "client_stars" ADD CONSTRAINT "client_stars_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_stars" ADD CONSTRAINT "client_stars_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "client_stars_client_idx" ON "client_stars" USING btree ("client_id");