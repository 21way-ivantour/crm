#!/bin/sh
# Нічна копія бази і файлів (запис 133). Окремий контейнер на тому ж образі PostgreSQL, що й база, тому версія pg_dump завжди збігається.
# Щоночі о 3:00 за Києвом нова копія замінює стару. Стара зникає лише тоді, коли нова повністю прочиталась.
# Стан пише в sync_state (ключ backup) - його показують «Інтеграції» та «Проблеми».
# Відновлення - README, розділ «Нічна копія».
set -u
DIR="${BACKUP_DIR:-/backups}"
FILES="${FILES_DIR:-/files}"
q() { psql -qtAX -v ON_ERROR_STOP=1 "$@"; }

# Записати поля стану: state '{"running": true}'
state() {
  printf '%s' "insert into sync_state (key, data) values ('backup', :'patch'::jsonb) on conflict (key) do update set data = sync_state.data || :'patch'::jsonb, updated_at = now()" | q -v patch="$1" >/dev/null
}

# Чи час робити копію: ще не було жодної, попросили кнопкою, або минула 3-тя ночі за Києвом. Після помилки - знову за годину
due() {
  q -c "with b as (select coalesce((select data from sync_state where key = 'backup'), '{}'::jsonb) as d),
      night as (select (date_trunc('day', now() at time zone 'Europe/Kyiv' - interval '3 hours') + interval '3 hours') at time zone 'Europe/Kyiv' as at)
    select case when coalesce((d->>'failedAt')::timestamptz > now() - interval '1 hour', false) and (d->>'requestedAt') is null then 0
      when (d->>'okAt') is null or (d->>'requestedAt') is not null or (d->>'okAt')::timestamptz < night.at then 1 else 0 end from b, night"
}

fail() {
  echo "Копія не зробилась: $1"
  rm -f "$DIR"/new.*
  state "$(printf '{"running": false, "requestedAt": null, "failedAt": "%s", "error": "%s"}' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1")"
}

run() {
  started=$(date +%s)
  state '{"running": true}'
  rm -f "$DIR"/new.*
  deals=$(q -c "select count(*) from deals") || { fail "база не відповідає"; return; }
  messages=$(q -c "select count(*) from messages") || { fail "база не відповідає"; return; }
  prev=$(q -c "select coalesce((data->>'messages')::bigint, 0) from sync_state where key = 'backup'")
  # Повідомлень стало вдвічі менше, ніж у минулій копії, - дані пошкоджено, останню добру копію не чіпаємо
  if [ "${prev:-0}" -gt 1000 ] && [ $((messages * 2)) -lt "$prev" ] && [ "${FORCE:-}" != "1" ]; then
    fail "у базі різко поменшало повідомлень: було $prev, стало $messages. Попередню копію збережено"; return
  fi
  pg_dump -Fc -Z 6 -f "$DIR/new.dump" 2>"$DIR/new.log" || { tail -3 "$DIR/new.log"; fail "pg_dump не завершився"; return; }
  # Читаємо копію до кінця: обірваний чи пошкоджений файл тут не пройде
  pg_restore -f /dev/null "$DIR/new.dump" 2>"$DIR/new.log" || { tail -3 "$DIR/new.log"; fail "копія не читається"; return; }
  files=0
  if [ -d "$FILES" ]; then
    tar -cf "$DIR/new.tar" -C "$FILES" . 2>"$DIR/new.log"
    # 1 - файл змінився під час читання (щойно зберегли картинку), це не помилка
    if [ $? -gt 1 ] || ! tar -tf "$DIR/new.tar" >/dev/null 2>&1; then tail -3 "$DIR/new.log"; fail "файли не скопіювались"; return; fi
    files=$(stat -c %s "$DIR/new.tar")
    mv -f "$DIR/new.tar" "$DIR/crm-files.tar"
  fi
  mv -f "$DIR/new.dump" "$DIR/crm-db.dump"
  rm -f "$DIR"/new.*
  chmod 644 "$DIR"/crm-*
  state "$(printf '{"running": false, "requestedAt": null, "failedAt": null, "error": null, "okAt": "%s", "dbBytes": %s, "filesBytes": %s, "deals": %s, "messages": %s, "seconds": %s}' \
    "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(stat -c %s "$DIR/crm-db.dump")" "$files" "$deals" "$messages" "$(($(date +%s) - started))")"
  echo "Копію зроблено: $deals угод, $messages повідомлень"
}

# Копія бази перед оновленням CRM: лишаємо 10 останніх. Код завершення 1 зупиняє оновлення
before_update() {
  mkdir -p "$DIR/before-update"
  rm -f "$DIR"/before-update/*.part
  # Порожня база (перший запуск) - копіювати нічого
  has=$(q -c "select to_regclass('public.deals') is not null") || { echo "База не відповідає"; return 1; }
  [ "$has" = "t" ] || { echo "База порожня, копія не потрібна"; return 0; }
  f="$DIR/before-update/$(date -u +%Y-%m-%d_%H-%M-%S).dump"
  pg_dump -Fc -Z 6 -f "$f.part" && pg_restore -f /dev/null "$f.part" || { rm -f "$f.part"; echo "Копія перед оновленням не зробилась"; return 1; }
  mv "$f.part" "$f"
  ls -1 "$DIR"/before-update/*.dump | sort -r | tail -n +11 | while read -r old; do rm -f "$old"; done
  echo "Копія перед оновленням: $f"
}

trap "exit 0" TERM INT
mkdir -p "$DIR"
if [ "${1:-}" = "before-update" ]; then before_update; exit $?; fi
if [ "${1:-}" = "once" ]; then run; exit 0; fi
while :; do
  [ "$(due 2>/dev/null)" = "1" ] && run
  sleep 60 & wait $!
done
