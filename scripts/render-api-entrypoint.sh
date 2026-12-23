#!/bin/bash
# Single-container entrypoint for Render free tier: MariaDB 10.11 co-located with the API.
# Free web services cannot receive private-network connections, so the DB runs on localhost.
# Data lives in the container filesystem (ephemeral on free plans) — staging/demo only.
set -e
DATADIR="${DATA_DIR:-/data/mysql}"
mkdir -p "$DATADIR" /run/mysqld
chown -R mysql:mysql "$DATADIR" /run/mysqld

wait_db() {
  for i in $(seq 1 60); do
    if mariadb-admin -uroot ping >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  echo "MariaDB did not become ready" >&2; return 1
}

if [ ! -d "$DATADIR/mysql" ]; then
  echo "Initializing MariaDB datadir at $DATADIR…"
  mariadb-install-db --user=mysql --datadir="$DATADIR" --skip-test-db >/dev/null
  mysqld_safe --datadir="$DATADIR" --user=mysql >/var/log/mariadb-init.log 2>&1 &
  wait_db
  PASS="${MARIADB_PASSWORD:-tgpass-dev}"
  mariadb -uroot <<SQL
CREATE DATABASE IF NOT EXISTS tgsocial CHARACTER SET utf8mb4;
CREATE USER IF NOT EXISTS 'tg'@'127.0.0.1' IDENTIFIED BY '${PASS}';
CREATE USER IF NOT EXISTS 'tg'@'localhost' IDENTIFIED BY '${PASS}';
GRANT ALL PRIVILEGES ON tgsocial.* TO 'tg'@'127.0.0.1';
GRANT ALL PRIVILEGES ON tgsocial.* TO 'tg'@'localhost';
FLUSH PRIVILEGES;
SQL
  mariadb-admin -uroot shutdown || true
  sleep 2
fi

echo "Starting MariaDB…"
mysqld_safe --datadir="$DATADIR" --user=mysql >/var/log/mariadb.log 2>&1 &
wait_db
echo "MariaDB ready. Starting API…"
exec "$@"
