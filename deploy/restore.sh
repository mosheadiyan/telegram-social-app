#!/usr/bin/env bash
# Restore a backup produced by backup.sh. Usage: ./deploy/restore.sh <backup.sql.gz> [DB_NAME]
set -euo pipefail
FILE="${1:?usage: restore.sh <backup.sql.gz> [DB_NAME]}"
DB_NAME="${2:-${DB_NAME:-tgsocial}}"
DB_HOST="${DB_HOST:-127.0.0.1}"
DB_PORT="${DB_PORT:-3306}"
DB_USER="${DB_USER:-tg}"
DB_PASS="${DB_PASS:-}"
echo "Restoring $FILE into database $DB_NAME (existing tables will be overwritten by the dump)..."
if [ "${TG_USE_DOCKER:-0}" = "1" ]; then
  docker exec -i "${TG_CONTAINER:-tg-maria}" mariadb -uroot -p"${TG_ROOT_PASS:-rootpass}" -e "CREATE DATABASE IF NOT EXISTS \`$DB_NAME\` CHARACTER SET utf8mb4;"
  gunzip -c "$FILE" | docker exec -i "${TG_CONTAINER:-tg-maria}" mariadb -uroot -p"${TG_ROOT_PASS:-rootpass}" "$DB_NAME"
else
  MYSQL_PWD="$DB_PASS" mysql -h "$DB_HOST" -P "$DB_PORT" -u "$DB_USER" -e "CREATE DATABASE IF NOT EXISTS \`$DB_NAME\` CHARACTER SET utf8mb4;"
  gunzip -c "$FILE" | MYSQL_PWD="$DB_PASS" mysql -h "$DB_HOST" -P "$DB_PORT" -u "$DB_USER" "$DB_NAME"
fi
echo "Restore complete."
