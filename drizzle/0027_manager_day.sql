CREATE TABLE "departure_invites" (
	"departure_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "departure_invites_departure_id_client_id_pk" PRIMARY KEY("departure_id","client_id")
);
--> statement-breakpoint
CREATE TABLE "quick_replies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"text" text NOT NULL,
	"direction_id" uuid,
	"owner_user_id" uuid,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "deals" ADD COLUMN "next_step_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "deals" ADD COLUMN "next_step_text" text;--> statement-breakpoint
ALTER TABLE "deals" ADD COLUMN "next_step_auto" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "deals" ADD COLUMN "people_count" integer;--> statement-breakpoint
ALTER TABLE "deals" ADD COLUMN "asked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "deals" ADD COLUMN "offered_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "deals" ADD COLUMN "talked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "deals" ADD COLUMN "signals_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "departure_invites" ADD CONSTRAINT "departure_invites_departure_id_departures_id_fk" FOREIGN KEY ("departure_id") REFERENCES "public"."departures"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "departure_invites" ADD CONSTRAINT "departure_invites_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "departure_invites" ADD CONSTRAINT "departure_invites_by_user_id_users_id_fk" FOREIGN KEY ("by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quick_replies" ADD CONSTRAINT "quick_replies_direction_id_directions_id_fk" FOREIGN KEY ("direction_id") REFERENCES "public"."directions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quick_replies" ADD CONSTRAINT "quick_replies_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quick_replies" ADD CONSTRAINT "quick_replies_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "departure_invites_client_idx" ON "departure_invites" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "quick_replies_owner_idx" ON "quick_replies" USING btree ("owner_user_id");--> statement-breakpoint
CREATE INDEX "deals_asked_idx" ON "deals" USING btree ("asked_at") WHERE asked_at is not null;--> statement-breakpoint
CREATE INDEX "deals_step_idx" ON "deals" USING btree ("next_step_at") WHERE next_step_at is not null;--> statement-breakpoint
CREATE INDEX "messages_created_idx" ON "messages" USING btree ("created_at");--> statement-breakpoint
-- «Сплячі» (запис 133): етап перед «База клієнтів». У порожній базі його створить початкове наповнення
INSERT INTO "stages" ("pipeline_id", "code", "name", "sort", "kind", "color", "is_active")
SELECT s."pipeline_id", 'sleeping', 'Сплячі', s."sort" - 5, 'open', '#A8A29E', true FROM "stages" s JOIN "pipelines" p ON p."id" = s."pipeline_id"
WHERE p."code" = 'main' AND s."code" = 'no_answer' ON CONFLICT DO NOTHING;--> statement-breakpoint
-- Нова галочка прав: спільні швидкі відповіді веде керівник відділу продажу
UPDATE "roles" SET "permissions" = jsonb_set("permissions", '{extra}', coalesce("permissions"->'extra', '{}'::jsonb) || '{"quick_replies": true}'::jsonb)
WHERE "code" = 'sales_head';--> statement-breakpoint
-- Напрямок тепер шукаємо і в наших повідомленнях - перевіряємо угоди без напрямку ще раз
UPDATE "deals" SET "custom_fields" = "custom_fields" - 'dirChecked' WHERE "direction_id" IS NULL AND "deleted_at" IS NULL AND "custom_fields" ? 'dirChecked';--> statement-breakpoint
INSERT INTO "quick_replies" ("title", "text", "created_at") VALUES
('Дати й ціна', '{імʼя}, найближчий тур «{напрямок}» - {дати}. Вартість {ціна} з людини, {місця}. Скільки вас буде?', now()),
('Уточнити деталі', '{імʼя}, підкажіть, будь ласка, скільки людей планує їхати та які дати вам зручні?', now() + interval '1 second'),
('Як забронювати', 'Щоб закріпити місце, потрібен аванс {аванс}. Надішліть, будь ласка, прізвище та імʼя, як у закордонному паспорті, і я підготую договір.', now() + interval '2 seconds'),
('Нагадати про пропозицію', '{імʼя}, вітаю! Чи ще актуальна для вас подорож «{напрямок}» {дати}? Зараз {місця}. Із радістю відповім на запитання.', now() + interval '3 seconds'),
('Запросити на вільні місця', '{імʼя}, вітаю! Ви раніше цікавились туром «{напрямок}». На {дати} {місця}, вартість {ціна} з людини. Надіслати вам програму?', now() + interval '4 seconds');
