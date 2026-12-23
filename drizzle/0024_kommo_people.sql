CREATE TABLE "kommo_chat_links" (
	"chat_id" text NOT NULL,
	"conversation_id" uuid NOT NULL,
	"hits" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "kommo_chat_links_chat_id_conversation_id_pk" PRIMARY KEY("chat_id","conversation_id")
);
--> statement-breakpoint
CREATE TABLE "kommo_contacts" (
	"contact_id" integer PRIMARY KEY NOT NULL,
	"name" text,
	"phones" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"emails" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"telegram" text,
	"instagram" text,
	"client_id" uuid,
	"created_at" timestamp with time zone,
	"checked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "kommo_leads" (
	"lead_id" integer PRIMARY KEY NOT NULL,
	"contact_id" integer,
	"pipeline_id" integer NOT NULL,
	"pipeline" text NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kommo_messages" (
	"event_id" text PRIMARY KEY NOT NULL,
	"talk_id" integer NOT NULL,
	"direction" "msg_direction" NOT NULL,
	"at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "kommo_talks" (
	"talk_id" integer PRIMARY KEY NOT NULL,
	"chat_id" text NOT NULL,
	"contact_id" integer,
	"lead_id" integer,
	"origin" text,
	"source_id" integer,
	"created_at" timestamp with time zone,
	"history_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "sync_state" (
	"key" text PRIMARY KEY NOT NULL,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "channel_identities" ADD COLUMN "folder_name" text;--> statement-breakpoint
ALTER TABLE "kommo_chat_links" ADD CONSTRAINT "kommo_chat_links_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kommo_contacts" ADD CONSTRAINT "kommo_contacts_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "kommo_chat_links_conv_idx" ON "kommo_chat_links" USING btree ("conversation_id");--> statement-breakpoint
CREATE INDEX "kommo_contacts_client_idx" ON "kommo_contacts" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "kommo_leads_contact_idx" ON "kommo_leads" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "kommo_messages_at_idx" ON "kommo_messages" USING btree ("at");--> statement-breakpoint
CREATE INDEX "kommo_messages_talk_idx" ON "kommo_messages" USING btree ("talk_id","at");--> statement-breakpoint
CREATE INDEX "kommo_talks_chat_idx" ON "kommo_talks" USING btree ("chat_id");--> statement-breakpoint
CREATE INDEX "kommo_talks_contact_idx" ON "kommo_talks" USING btree ("contact_id");--> statement-breakpoint
-- Запис 129: в архіві Instagram назва папки - це найчастіше транслітероване імʼя, а не нік
UPDATE channel_identities SET folder_name = username, username = NULL WHERE external_user_id LIKE 'archive:%' AND username IS NOT NULL;
