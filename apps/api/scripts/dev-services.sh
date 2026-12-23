#!/bin/bash
# Local dev services (MariaDB 10.11 + Redis 7) for integration tests on a machine with Docker.
# MariaDB is mapped to host port 3307 (3306 is often taken by a local MySQL install).
#   bash scripts/dev-services.sh up|down
set -euo pipefail
case "${1:-up}" in
  up)
    docker rm -f tg-maria tg-redis 2>/dev/null || true
    docker run -d --name tg-maria -e MARIADB_ROOT_PASSWORD=rootpass -e MARIADB_DATABASE=tgsocial -p 3307:3306 mariadb:10.11
    docker run -d --name tg-redis -p 6379:6379 redis:7
    for i in $(seq 1 30); do docker exec tg-maria mariadb -uroot -prootpass -e 'SELECT 1' >/dev/null 2>&1 && break; sleep 2; done
    docker exec tg-maria mariadb -uroot -prootpass -e "CREATE USER IF NOT EXISTS 'tg'@'%' IDENTIFIED BY 'tgpass'; GRANT ALL PRIVILEGES ON *.* TO 'tg'@'%' WITH GRANT OPTION; FLUSH PRIVILEGES;"
    echo "MariaDB: mysql://tg:tgpass@127.0.0.1:3307/tgsocial_phase2   Redis: redis://127.0.0.1:6379"
    echo "Run tests: TEST_MYSQL_URL=mysql://tg:tgpass@127.0.0.1:3307/tgsocial_phase2 TEST_REDIS_URL=redis://127.0.0.1:6379 npm run test"
    ;;
  down) docker rm -f tg-maria tg-redis ;;
esac
