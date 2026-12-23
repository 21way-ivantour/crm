-- Хто відмовився чи відклав, тому крок - через 14 днів, а не через 2: перерахувати дати, які ставила CRM
update deals set signals_at = null where status = 'open' and next_step_auto;
