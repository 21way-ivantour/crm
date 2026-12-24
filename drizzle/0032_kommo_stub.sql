-- Замість пересланого допису, історії чи рілс Kommo віддає англійську заглушку - у стрічці це вкладення (запис 141)
UPDATE "messages" SET "text" = NULL, "meta" = coalesce("meta", '{}'::jsonb) || '{"media":["file"]}'::jsonb
WHERE "external_id" LIKE 'kommo:%' AND "text" = 'The message could not be displayed due to API restrictions';
