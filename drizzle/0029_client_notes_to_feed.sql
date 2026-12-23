-- Блок «Дані клієнта» з картки прибрано (запис 135): записане в «Нотатки» та «Інші месенджери» стає звичайними нотатками в переписці
insert into notes (client_id, text)
select c.id, btrim(c.notes) from clients c
where btrim(coalesce(c.notes, '')) <> '' and c.deleted_at is null and not exists (select 1 from notes n where n.client_id = c.id and n.text = btrim(c.notes));
--> statement-breakpoint
insert into notes (client_id, text)
select c.id, 'Інші месенджери: ' || btrim(c.custom_fields->>'otherMessengers') from clients c
where btrim(coalesce(c.custom_fields->>'otherMessengers', '')) <> '' and c.deleted_at is null
  and not exists (select 1 from notes n where n.client_id = c.id and n.text = 'Інші месенджери: ' || btrim(c.custom_fields->>'otherMessengers'));
