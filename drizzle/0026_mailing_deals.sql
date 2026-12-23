-- Запис 131: власник вирішив, що кожен отримувач розсилки одразу стає угодою «В роботі». Повертаємо угоди, які розпізнавання розсилок прибрало з воронки 23.12
UPDATE deals d SET deleted_at = NULL, delete_reason = NULL
WHERE d.delete_reason = 'Розсилка: людина ще не відповіла' AND d.deleted_at IS NOT NULL AND d.deleted_by_user_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM deals o WHERE o.client_id = d.client_id AND o.pipeline_id = d.pipeline_id AND o.status = 'open' AND o.deleted_at IS NULL)
  AND d.id = (SELECT x.id FROM deals x WHERE x.client_id = d.client_id AND x.pipeline_id = d.pipeline_id AND x.delete_reason = d.delete_reason ORDER BY x.created_at DESC LIMIT 1);
--> statement-breakpoint
INSERT INTO deal_tags (deal_id, tag_id)
SELECT d.id, t.id FROM deals d JOIN tags t ON t.code = 'mailing'
WHERE d.deleted_at IS NULL AND d.status = 'open' AND EXISTS (SELECT 1 FROM messages m WHERE m.client_id = d.client_id AND m.direction = 'out' AND m.meta->>'mailing' = 'true'
  AND m.sent_at BETWEEN d.created_at - interval '2 minutes' AND d.created_at + interval '2 minutes')
ON CONFLICT DO NOTHING;
