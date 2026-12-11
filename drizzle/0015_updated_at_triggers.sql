-- updated_at оновлюється базою при будь-якій зміні рядка (раніше - лише там, де код не забував).
-- На цьому тримаються «відбитки» для швидкого опитування дошки угод і робочого місця.
CREATE OR REPLACE FUNCTION crm_touch_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
DROP TRIGGER IF EXISTS deals_touch_updated_at ON deals;
--> statement-breakpoint
CREATE TRIGGER deals_touch_updated_at BEFORE UPDATE ON deals FOR EACH ROW EXECUTE FUNCTION crm_touch_updated_at();
--> statement-breakpoint
DROP TRIGGER IF EXISTS clients_touch_updated_at ON clients;
--> statement-breakpoint
CREATE TRIGGER clients_touch_updated_at BEFORE UPDATE ON clients FOR EACH ROW EXECUTE FUNCTION crm_touch_updated_at();
