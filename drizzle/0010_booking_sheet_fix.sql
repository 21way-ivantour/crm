ALTER TABLE "bookings" DROP CONSTRAINT "bookings_contract_no_unique";--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "external_key" text;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "seats" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
CREATE INDEX "bookings_contract_idx" ON "bookings" USING btree ("contract_no");--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_external_key_unique" UNIQUE("external_key");--> statement-breakpoint
-- 11.12: перший імпорт таблиці бронювань читав застарілий формат і привʼязав броні до старого списку виїздів.
-- Прибираємо все, що він створив (броні, оплати, угоди «Продукт», створені імпортом), щоб завантажити файл заново.
CREATE TABLE "_imp_deals" AS
  SELECT DISTINCT d.id FROM deals d
  JOIN bookings b ON b.deal_id = d.id AND b.source = 'sheet'
  JOIN pipelines p ON p.id = d.pipeline_id AND p.code = 'product'
  WHERE EXISTS (SELECT 1 FROM deal_stage_history h WHERE h.deal_id = d.id AND h.reason = 'created' AND h.by_user_id IS NULL);--> statement-breakpoint
UPDATE deals d SET departure_id = NULL FROM bookings b
  WHERE b.deal_id = d.id AND b.source = 'sheet' AND d.departure_id = b.departure_id AND d.id NOT IN (SELECT id FROM "_imp_deals");--> statement-breakpoint
DELETE FROM payments WHERE booking_id IN (SELECT id FROM bookings WHERE source = 'sheet');--> statement-breakpoint
DELETE FROM bookings WHERE source = 'sheet';--> statement-breakpoint
UPDATE touchpoints SET deal_id = NULL WHERE deal_id IN (SELECT id FROM "_imp_deals");--> statement-breakpoint
DELETE FROM tasks WHERE deal_id IN (SELECT id FROM "_imp_deals");--> statement-breakpoint
DELETE FROM notes WHERE deal_id IN (SELECT id FROM "_imp_deals");--> statement-breakpoint
DELETE FROM deal_tags WHERE deal_id IN (SELECT id FROM "_imp_deals");--> statement-breakpoint
DELETE FROM deal_stage_history WHERE deal_id IN (SELECT id FROM "_imp_deals");--> statement-breakpoint
DELETE FROM deals WHERE id IN (SELECT id FROM "_imp_deals");--> statement-breakpoint
DROP TABLE "_imp_deals";
