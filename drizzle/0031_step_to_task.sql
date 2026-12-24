-- «Наступний крок» прибрано (запис 142): крок, який поставив менеджер, стає задачею на той самий день
INSERT INTO "tasks" ("title", "kind", "client_id", "deal_id", "assignee_user_id", "created_by_user_id", "due_at")
SELECT coalesce(nullif(trim(d."next_step_text"), ''), 'Повторний доторк'), 'manual', d."client_id", d."id", coalesce(h."user_id", d."responsible_user_id"), h."user_id", d."next_step_at"
FROM "deals" d
LEFT JOIN LATERAL (SELECT f."user_id" FROM "field_history" f WHERE f."entity" = 'deal' AND f."entity_id" = d."id" AND f."field" = 'nextStepAt' AND f."user_id" IS NOT NULL ORDER BY f."created_at" DESC LIMIT 1) h ON true
WHERE d."status" = 'open' AND d."deleted_at" IS NULL AND d."next_step_at" IS NOT NULL AND NOT d."next_step_auto";
--> statement-breakpoint
UPDATE "deals" SET "next_step_at" = NULL, "signals_at" = NULL WHERE "next_step_at" IS NOT NULL AND NOT "next_step_auto";
--> statement-breakpoint
UPDATE "deals" SET "next_step_text" = NULL, "next_step_auto" = false WHERE "next_step_text" IS NOT NULL OR "next_step_auto";
--> statement-breakpoint
-- «Повторне касання» → «Повторний доторк» (запис 143): шаблон і вже поставлені задачі
UPDATE "task_templates" SET "title" = replace("title", 'Повторне касання', 'Повторний доторк') WHERE "title" LIKE '%Повторне касання%';
--> statement-breakpoint
UPDATE "tasks" SET "title" = replace("title", 'Повторне касання', 'Повторний доторк') WHERE "title" LIKE '%Повторне касання%';
