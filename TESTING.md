# Testing

```bash
npm run test          # SQLite suite (default): 32 passed, MariaDB/Redis suites skipped
# Full suite against real MariaDB 10.11 + Redis 7 (Docker rig):
bash apps/api/scripts/dev-services.sh up
TEST_MYSQL_URL=mysql://tg:tgpass@127.0.0.1:3307/tgsocial_phase2 \
TEST_REDIS_URL=redis://127.0.0.1:6379 npm run test        # 38 passed
npm run typecheck && npm run build
```

## Coverage (38 tests, all executed — 0 skipped in the full run)

- **Original 21** (`tests/app.test.ts`): Telegram initData (valid/tampered/expired + live endpoint),
  license format/hash/JWT, RBAC on generation, activation unlock, duplicate (409), revocation blocks
  API, expiry, invalid key, DM/group/channel authorization, discover, admin stats, upload MIME rejection.
- **Phase 2 — SQLite** (`tests/phase2.test.ts`, 11 tests): production env validation (throw + accept),
  webhook secret 401/200, **5-way concurrent activation → exactly 1 winner**, private media
  (member 200 / outsider 403 / anon 401), removed-member + banned-rejoin enforcement, cursor
  pagination without overlap, **live socket disconnected on license revocation + API 403 + refused reconnect**.
- **Phase 2 — MariaDB 10.11.20** (`tests/mariadb.test.ts`, 4 tests): migrations create the 25 app
  tables (+ Drizzle journal), full DM/group/channel/license flow on MariaDB, 5-way concurrent
  activation with `SELECT … FOR UPDATE` → exactly 1 winner, failed activation rollback.
- **Phase 2 — Redis** (`tests/redis.test.ts`, 2 tests): message sent through instance 2's socket is
  received by a client connected to instance 1 (Redis adapter), presence visible cross-instance.

## Load test (measured, `apps/api/scripts/loadtest.mjs`, single dev machine, MariaDB-in-Docker + Redis)

| Phase | Result |
|---|---|
| `GET /api/health`, 50-way concurrency, 10 s | 9,130 req/s, 0 errors, p95 8 ms |
| `GET /api/conversations` (licensed, DB), 25-way, 10 s | 1,353 req/s, 0 errors, p95 22 ms |
| Socket.IO connect, 300 clients | 300/300 connected in 362 ms |
| Socket.IO connect, 1,000 clients | 1,000/1,000 connected in ~1.1 s, 0 failures |

Connection establishment at 1,000 clients is measured evidence only — sustained messaging load at
1,000 concurrent users was **not** load-tested and is not claimed. Re-run on target hardware with
`prepare-loadtest.mjs` + `loadtest.mjs` before capacity sign-off.

## Migration / backup checks executed
- MariaDB migrations applied on a fresh database by `createApp` (25 tables verified via `information_schema`).
- `deploy/backup.sh` → `deploy/restore.sh` round-trip on MariaDB: restored DB had all 25 tables and intact rows.
- `/api/ready` against the production build returned `{"ok":true,"db":true,"redis":true,"dialect":"mysql"}`.
