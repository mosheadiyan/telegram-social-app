#!/usr/bin/env bash
# Backup MariaDB (mysqldump) — Ubuntu production.
# Non-docker:  BACKUP_DIR=/var/backups/telegram-social ./deploy/backup.sh
# Local docker test rig: TG_USE_DOCKER=1 TG_CONTAINER=tg-maria ./deploy/backup.sh
set -euo pipefail
BACKUP_DIR="${BACKUP_DIR:-/var/backups/telegram-social}"
DB_NAME="${DB_NAME:-tgsocial}"
DB_HOST="${DB_HOST:-127.0.0.1}"
DB_PORT="${DB_PORT:-3306}"
DB_USER="${DB_USER:-tg}"
DB_PASS="${DB_PASS:-}"
RETAIN_DAYS="${RETAIN_DAYS:-14}"
mkdir -p "$BACKUP_DIR"
TS="$(date +%Y%m%d-%H%M%S)"
OUT="$BACKUP_DIR/tgsocial-$TS.sql.gz"
if [ "${TG_USE_DOCKER:-0}" = "1" ]; then
  docker exec "${TG_CONTAINER:-tg-maria}" mariadb-dump -uroot -p"${TG_ROOT_PASS:-rootpass}" "$DB_NAME" | gzip > "$OUT"
else
  MYSQL_PWD="$DB_PASS" mysqldump --single-transaction --routines --triggers -h "$DB_HOST" -P "$DB_PORT" -u "$DB_USER" "$DB_NAME" | gzip > "$OUT"
fi
echo "Backup written: $OUT ($(du -h "$OUT" | cut -f1))"
find "$BACKUP_DIR" -name 'tgsocial-*.sql.gz' -mtime +"$RETAIN_DAYS" -delete
