ALTER TABLE "kommo_leads" ADD COLUMN "tags" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
-- Запис 130: копії повідомлень, що лишились у розмовах-дублях після злиття, показувались і рахувались двічі
UPDATE messages m SET meta = coalesce(m.meta, '{}'::jsonb) || jsonb_build_object('dupOf', k.id::text)
FROM conversations o, messages k, conversations kc
WHERE o.id = m.conversation_id AND o.merged_into_id IS NOT NULL AND coalesce(m.meta->>'dupOf', '') = ''
  AND k.external_id = m.external_id AND k.id <> m.id AND k.client_id = m.client_id
  AND kc.id = k.conversation_id AND kc.merged_into_id IS NULL AND kc.channel_account_id = o.channel_account_id;
