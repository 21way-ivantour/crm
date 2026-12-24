#!/bin/sh
# Відновити базу з нічної копії (запускати на сервері в каталозі CRM, лише за словом власника):
#   docker compose stop app worker && docker compose run --rm backup sh /restore.sh && docker compose up -d
# Повернути базу, якою вона була перед оновленням: docker compose run --rm -e DUMP=before-update/<файл>.dump backup sh /restore.sh (файли не чіпає)
# Спершу копія відновлюється поруч (crm_restore), і лише якщо все пройшло - бази міняються місцями. Стара лишається як crm_before_restore.
set -eu
DIR="${BACKUP_DIR:-/backups}"
DB="${PGDATABASE:-crm}"
sq() { PGDATABASE=postgres psql -qX -v ON_ERROR_STOP=1 "$@"; }
sq -c "drop database if exists ${DB}_restore" -c "create database ${DB}_restore"
pg_restore -d "${DB}_restore" --no-owner --exit-on-error -j 2 "$DIR/${DUMP:-crm-db.dump}"
echo "У копії: $(psql -tAX -d "${DB}_restore" -c "select (select count(*) from deals) || ' угод, ' || (select count(*) from messages) || ' повідомлень'")"
[ "${CHECK_ONLY:-}" = "1" ] && { sq -c "drop database ${DB}_restore"; exit 0; }
sq -c "select pg_terminate_backend(pid) from pg_stat_activity where datname = '$DB' and pid <> pg_backend_pid()" >/dev/null
sq -c "drop database if exists ${DB}_before_restore" -c "alter database \"$DB\" rename to ${DB}_before_restore" -c "alter database ${DB}_restore rename to \"$DB\""
[ -z "${DUMP:-}" ] && [ -f "$DIR/crm-files.tar" ] && [ -d "${FILES_DIR:-/files}" ] && tar -xf "$DIR/crm-files.tar" -C "${FILES_DIR:-/files}"
echo "Базу відновлено. Попередня лишилась як ${DB}_before_restore"
