CREATE TABLE "client_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" uuid NOT NULL,
	"deal_id" uuid,
	"category" text DEFAULT 'Інше' NOT NULL,
	"storage_key" text NOT NULL,
	"mime" text NOT NULL,
	"file_name" text,
	"size_bytes" integer NOT NULL,
	"uploaded_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "country" text;--> statement-breakpoint
ALTER TABLE "client_documents" ADD CONSTRAINT "client_documents_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_documents" ADD CONSTRAINT "client_documents_deal_id_deals_id_fk" FOREIGN KEY ("deal_id") REFERENCES "public"."deals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_documents" ADD CONSTRAINT "client_documents_uploaded_by_user_id_users_id_fk" FOREIGN KEY ("uploaded_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "client_documents_client_idx" ON "client_documents" USING btree ("client_id");--> statement-breakpoint
-- Запис 100: нова структура воронок. «Фоллоуап» стає «Переписка / консультація», «Не відповідає» - «База клієнтів»
UPDATE "stages" s SET "name" = 'Переписка / консультація' FROM "pipelines" p WHERE s.pipeline_id = p.id AND p.code = 'main' AND s.code = 'followup';--> statement-breakpoint
UPDATE "stages" s SET "name" = 'База клієнтів', "color" = '#94A3B8' FROM "pipelines" p WHERE s.pipeline_id = p.id AND p.code = 'main' AND s.code = 'no_answer';--> statement-breakpoint
-- «Бронь» у продажах: з авансом - у «Продукт / Оплата», без авансу - у «Переписка / консультація»
CREATE TEMP TABLE r15 AS SELECT d.id AS deal_id, d.stage_id AS from_id, pb.id AS to_id, pb.pipeline_id AS to_pipe
  FROM deals d JOIN stages s ON s.id = d.stage_id JOIN pipelines p ON p.id = s.pipeline_id AND p.code = 'main' AND s.code = 'booking'
  CROSS JOIN (SELECT s2.id, s2.pipeline_id FROM stages s2 JOIN pipelines p2 ON p2.id = s2.pipeline_id WHERE p2.code = 'product' AND s2.code = 'booking') pb
  WHERE d.status = 'open' AND d.deleted_at IS NULL AND d.advance_paid_at IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM deals o WHERE o.client_id = d.client_id AND o.pipeline_id = pb.pipeline_id AND o.status = 'open' AND o.deleted_at IS NULL);--> statement-breakpoint
INSERT INTO deal_stage_history (deal_id, from_stage_id, to_stage_id, reason) SELECT deal_id, from_id, to_id, 'restructure_15_12' FROM r15;--> statement-breakpoint
UPDATE deals d SET pipeline_id = r.to_pipe, stage_id = r.to_id, stage_changed_at = now(), board_position = NULL FROM r15 r WHERE d.id = r.deal_id;--> statement-breakpoint
DROP TABLE r15;--> statement-breakpoint
-- Перенесення всередині воронки: (воронка, зі старого етапу, на новий)
CREATE TEMP TABLE r15m (pipe text, from_code text, to_code text);--> statement-breakpoint
INSERT INTO r15m VALUES ('main', 'booking', 'followup'), ('product', 'paid_full', 'booking'), ('product', 'in_group', 'booking'),
  ('retention', 'offer_sent', 'after_trip'), ('retention', 'interested', 'after_trip');--> statement-breakpoint
CREATE TEMP TABLE r15 AS SELECT d.id AS deal_id, d.stage_id AS from_id, t.id AS to_id
  FROM r15m m JOIN pipelines p ON p.code = m.pipe JOIN stages f ON f.pipeline_id = p.id AND f.code = m.from_code
  JOIN stages t ON t.pipeline_id = p.id AND t.code = m.to_code JOIN deals d ON d.stage_id = f.id;--> statement-breakpoint
INSERT INTO deal_stage_history (deal_id, from_stage_id, to_stage_id, reason) SELECT deal_id, from_id, to_id, 'restructure_15_12' FROM r15;--> statement-breakpoint
UPDATE deals d SET stage_id = r.to_id, stage_changed_at = now(), board_position = NULL FROM r15 r WHERE d.id = r.deal_id;--> statement-breakpoint
DROP TABLE r15;--> statement-breakpoint
DROP TABLE r15m;--> statement-breakpoint
-- Етапи, яких більше немає, ховаємо (історія і закриті угоди на них зберігаються)
UPDATE "stages" s SET "is_active" = false FROM "pipelines" p WHERE s.pipeline_id = p.id AND (
  (p.code = 'main' AND s.code IN ('booking', 'won')) OR (p.code = 'product' AND s.code IN ('paid_full', 'in_group', 'won'))
  OR (p.code = 'retention' AND s.code IN ('offer_sent', 'interested', 'won')));--> statement-breakpoint
UPDATE "stages" s SET "name" = 'Оплата' FROM "pipelines" p WHERE s.pipeline_id = p.id AND p.code = 'product' AND s.code = 'booking';--> statement-breakpoint
UPDATE "stages" s SET "name" = 'База клієнтів' FROM "pipelines" p WHERE s.pipeline_id = p.id AND p.code = 'retention' AND s.code = 'after_trip';--> statement-breakpoint
-- Воронки «Індивідуальні тури» і «B2B-партнери» прибрано (угоди не видаляються, воронка в архіві)
UPDATE "pipelines" SET "is_active" = false WHERE code IN ('individual', 'b2b');
