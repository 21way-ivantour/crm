CREATE INDEX "messages_sent_idx" ON "messages" USING btree ("sent_at");--> statement-breakpoint
-- Назва угоди «Клієнт · Напрямок» іде за напрямком, звідки б його не поставили (картка, гайд, реклама, таблиця). Свої назви не змінюються.
CREATE OR REPLACE FUNCTION crm_deal_title_direction() RETURNS trigger AS $$
DECLARE
  old_name text := coalesce((SELECT name FROM directions WHERE id = OLD.direction_id), 'Звернення');
  new_name text := coalesce((SELECT name FROM directions WHERE id = NEW.direction_id), 'Звернення');
BEGIN
  IF NEW.title = OLD.title AND right(NEW.title, length(old_name) + 3) = ' · ' || old_name THEN
    NEW.title := left(NEW.title, length(NEW.title) - length(old_name)) || new_name;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
DROP TRIGGER IF EXISTS deals_title_direction ON deals;
--> statement-breakpoint
CREATE TRIGGER deals_title_direction BEFORE UPDATE OF direction_id ON deals FOR EACH ROW
  WHEN (OLD.direction_id IS DISTINCT FROM NEW.direction_id) EXECUTE FUNCTION crm_deal_title_direction();
--> statement-breakpoint
UPDATE deals d SET title = left(d.title, length(d.title) - length('Звернення')) || dir.name
  FROM directions dir WHERE dir.id = d.direction_id AND d.title LIKE '% · Звернення';
--> statement-breakpoint
-- «/ DM» у назвах кампаній - це Direct, а не країна
UPDATE ad_catalog SET geo = NULL WHERE geo = 'DM';
--> statement-breakpoint
UPDATE touchpoints SET geo = NULL WHERE geo = 'DM';
--> statement-breakpoint
-- Гайд надіслано, якщо наша відповідь була одразу після кодового слова: для запитів, які вже є
INSERT INTO guide_events (guide_id, client_id, kind, at, meta)
  SELECT DISTINCT ON (e.guide_id, e.client_id) e.guide_id, e.client_id, 'sent', m.sent_at, jsonb_build_object('messageId', m.id, 'byReply', true)
  FROM guide_events e JOIN messages m ON m.client_id = e.client_id AND m.direction = 'out' AND m.sent_at BETWEEN e.at AND e.at + interval '2 minutes'
  WHERE e.kind = 'requested' AND NOT EXISTS (SELECT 1 FROM guide_events s WHERE s.guide_id = e.guide_id AND s.client_id = e.client_id AND s.kind = 'sent')
  ORDER BY e.guide_id, e.client_id, m.sent_at;
