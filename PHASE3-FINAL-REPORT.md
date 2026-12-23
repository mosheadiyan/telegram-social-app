# PHASE 3 — Final Production Verification Report

Baseline before any Phase-3 change: **38/38 tests passed** (full MariaDB+Redis env), typecheck clean.
Final: **49/49 tests passed** (21 Phase-1 + 17 Phase-2 + 11 Phase-3), typecheck clean, production builds pass.
No features removed; no parent-directory projects modified; not a git repo (no Git status available).

Statuses: **VERIFIED** = executed with evidence · **IMPLEMENTED BUT NOT LIVE-VERIFIED** = code complete, needs real external service · **NOT VERIFIED** · **BLOCKED** = credentials/service unavailable.

## 1. Changes implemented (targeted, no rewrites)
- Security headers via `@fastify/helmet` (nosniff, frame/CSP headers on API responses).
- Production 500 responses are generic (`Server error`); details logged server-side only.
- Upload rate limit: 30/min/user (429) on top of licensed-only + MIME/size checks.
- Orphan-attachment cleanup: `POST /api/admin/cleanup-orphans` (admin-only) deletes unlinked
  attachments past a threshold (rows + local files); linked attachments untouched.
- Bot-token env alias: `TELEGRAM_BOT_TOKEN` honored when `BOT_TOKEN` unset.
- Redis resilience: unbounded capped-backoff reconnect; adapter attached only after a successful
  ping (2.5 s timeout), otherwise logged single-instance fallback (no silent breakage).
- **Bot API notification semaphore** (max 5 concurrent, queue drops after 100): load tests showed
  unbounded per-notification external calls were the single largest latency factor (below).
- **Batched notification fan-out** (`notifyMany`): one multi-row insert + one user lookup per
  group/channel post instead of per-member insert+lookup (measured bottleneck at 250 users).
- `/api/admin/metrics` (admin-only): RSS/heap, event-loop delay percentiles, socket count, presence count.
- MariaDB health ping now times out after 3 s (readiness probes cannot hang indefinitely).

## 2. Files modified / added
Modified: `apps/api/src/app.ts`, `apps/api/src/config.ts`, `apps/api/src/store.ts`, `apps/api/package.json`
(+lock), `apps/web/src/App.tsx` (Phase 2, unchanged this phase except none), `.env.example`.
Added: `apps/api/tests/phase3.test.ts`, `apps/api/scripts/loadtest-sustained.mjs`,
`apps/api/scripts/telegram-check.mjs`, this report. Docs updated: `DATABASE.md`, `SECURITY.md`,
`DEPLOYMENT.md`, `TESTING.md`, `ARCHITECTURE.md`, `deploy/README-deploy.md` (Phases 2–3).

## 3. Security findings
Fixed this phase: missing security headers; verbose prod 500s; no upload rate limit; orphaned
attachments accumulated forever; Redis-dead adapter could attach blindly; unbounded Bot API fan-out.
Verified intact (tests): initData HMAC + freshness (forged/different-token → 401 at API level),
dev-login disabled in production, license single-use/atomic/concurrent (exactly-one-winner),
revoked/suspended users get API 403 + socket refusal + live-socket eviction, private media
(member 200 / outsider 403 / anonymous 401), group kick/ban enforcement, channel publish RBAC,
webhook secret 401/200, production env fail-fast, metrics admin-only, no `dangerouslySetInnerHTML`
in the web app (React escaping), no secret values in code/logs (only masked DSN + boolean bot flag),
parameterized Drizzle queries throughout (no string-built SQL except `views = views + 1`).
**No E2EE is implemented or claimed.**

## 4. Tests
| Suite | Result |
|---|---|
| Phase 1 (`app.test.ts`) | 21/21 passed |
| Phase 2 SQLite (`phase2.test.ts`) | 11/11 passed |
| Phase 2 MariaDB 10.11.20 (`mariadb.test.ts`) | 4/4 passed |
| Phase 2 Redis (`redis.test.ts`) | 2/2 passed |
| Phase 3 (`phase3.test.ts`) | 11/11 passed |
| **Total (full env)** | **49/49 passed, 0 skipped** |
| Default SQLite run | 43 passed, 6 skipped (gated MariaDB/Redis) |

Typecheck API+Web clean · production API+Web builds pass · fresh SQLite migration applies cleanly.

## 5. Telegram live integration — BLOCKED
No `.env` and no `BOT_TOKEN`/`TELEGRAM_BOT_TOKEN` exist in this environment; `scripts/telegram-check.mjs`
correctly exits `BLOCKED` without printing secrets. Status per item:
getMe/setMyCommands/setChatMenuButton/setWebhook/getWebhookInfo//start/Mini-App-button/initData-live/license-in-Telegram:
**NOT VERIFIED** (code paths are implemented and unit/integration-tested with correctly signed payloads —
**IMPLEMENTED BUT NOT LIVE-VERIFIED**). Manual checklist: `TELEGRAM-PRODUCTION.md`. Run on staging:
```bash
BOT_TOKEN=… TELEGRAM_BOT_USERNAME=… TELEGRAM_WEBHOOK_SECRET=… MINI_APP_URL=https://staging.example.com \
  node apps/api/scripts/telegram-check.mjs --apply
```

## 6. Sustained load measurements (rig-specific — read the caveat)
Topology: load client **and** API on one Windows host; MariaDB 10.11 + Redis 7 in WSL Docker
(host port 3307, NAT RTT inflated vs co-located production). Script: `scripts/loadtest-sustained.mjs`
(real licensed users; DM socket acks, typing, shared-group posts, channel publishes, REST pagination,
staggered reconnects; 60 s per scenario). Results are **lower bounds for this rig**, not production capacity.

| Scenario | DM ack ok / err(timeouts) | ack p50/p95 | Group ok | Pagination p50 | Server peak RSS/heap | ELD p95 |
|---|---|---|---|---|---|---|
| 100 users (before fixes: pool 10, no semaphore) | 2991 / 24 | 1022 ms / 3319 ms | 228/229 | 926 ms | 421 MB / 156 MB | 32 ms |
| 100 users (final config) | 3019 / 1 | **30 ms / 262 ms** | 251/251 | 51 ms | 212 MB / 110 MB | 32 ms |
| 250 users (after fan-out batching) | 7283 / 135 | 797 ms / 1398 ms | 569/577 | 1054 ms | 270 MB / 167 MB | 32 ms |
| 500 users | 5530 / 6140 | 2145 ms / 8609 ms | 130/360 | 21423 ms | 719 MB / 559 MB | 34 ms |
| 1000 users, 30 s | 6782 / 2936 (226 msg/s acked) | 4001 ms / 8083 ms | 0 acked in window | none completed | 724 MB / 494 MB | 33 ms |

All sockets connected at every scale (1000/1000 in 1.26 s); all reconnects succeeded; DB threads
pinned at pool size (26 with `DB_POOL_SIZE=25`); Redis stayed ≤1.9 MB. **Interpretation:** bottleneck =
DB pool queueing + ~10 sequential queries per message over WSL-NAT RTT + O(members) notification
writes per group message (the load runs generated **764,367 notification rows**). 100-user sustained
behavior is healthy; 250 is degraded-but-functional; 500/1000 are **not** production-ready **on this rig**.
Re-run on staging hardware (co-located MariaDB, separate load client) before any capacity claim.

## 7. MariaDB verification — VERIFIED
Real MariaDB **10.11.20**: migrations create 25 app tables (+Drizzle journal); concurrent activation
exactly-one-winner; rollback leaves state unchanged; cursor pagination correct; pool behavior observed
under load (threads = pool cap, queueing rather than errors); pause→`/api/ready` times out (now bounded
at 3 s), `/health` unaffected; unpause→ready recovers. Exact-count backup/restore: see §9.

## 8. Redis verification — VERIFIED (with documented degradation)
Redis adapter cross-instance delivery + presence tested live. Failure drill executed:
`docker kill tg-redis` → `/api/ready` correctly `503 {db:true, redis:false}`, `/health` OK, REST auth
still works; degraded = cross-instance broadcast, distributed presence/rate-limit (memory fallback).
`docker start tg-redis` → readiness recovered **without app restart** (clients reconnect).
Typing keys expire in 3 s (TTL). Single-instance mode without Redis: **VERIFIED** (Phase-3 test with dead `REDIS_URL`).

## 9. Backup/restore verification — VERIFIED
`deploy/backup.sh` (mysqldump, gzip, 14-day retention) → `deploy/restore.sh` into a fresh database.
Exact `COUNT(*)` equality on all checked tables: users 1010, licenses 2404, activations 1003,
conversations 501, messages 50740, groups 8, group_members 2302, channels 8, channel_members 2302,
message_attachments 0, notifications 764367. Backups default to `/var/backups/telegram-social`
(outside web root); no credentials in backup files (data only).

## 10. Production deployment readiness — IMPLEMENTED BUT NOT LIVE-VERIFIED
Ubuntu 24.04 + MariaDB 10.11 + Redis 7 + Nginx/certbot + systemd + logrotate + daily backups +
health/readiness are documented with exact commands (`deploy/README-deploy.md`, `DEPLOYMENT.md`) and
were exercised component-wise locally (MariaDB/Redis failure drills, readiness, backup/restore).
Not yet exercised: an actual Ubuntu host, TLS issuance, firewall rules, systemd restart on a real VM.

## 11. Media/storage audit
Local storage **VERIFIED**: licensed-session + membership authorization, MIME allowlist, 50 MB cap,
30/min upload rate limit, randomized filenames, path-traversal stripped, orphan cleanup endpoint.
S3-compatible: signed PUT + 1-hour presigned GET **IMPLEMENTED BUT NOT LIVE-VERIFIED** (no real bucket
available in this environment).

## 12. Remaining risks
1. Telegram live flow unverified (needs real bot + HTTPS) — §5.
2. Sustained capacity beyond ~100 concurrent users on one small host is **not** established;
   notification fan-out is O(members) row writes per group message — consider collapsing group
   notifications or a `notification_preferences` rollup before large groups; raise `DB_POOL_SIZE`
   and co-locate MariaDB on staging, then re-run `loadtest-sustained.mjs`.
3. Per-message sequential query count (~10) dominates latency — batch `serializeMessage` lookups if profiled hot.
4. Heap growth observed at 500–1000 rig users (GC pressure from fan-out); monitor via `/api/admin/metrics` on staging.
5. Real S3 bucket, TLS termination, and systemd-on-Ubuntu restart remain staging checks.

## 13. Exact staging commands
```bash
# services rig OR real Ubuntu packages (see deploy/README-deploy.md for the full guide)
bash apps/api/scripts/dev-services.sh up        # local MariaDB 10.11 (:3307) + Redis (:6379) via Docker
TEST_MYSQL_URL=mysql://tg:tgpass@127.0.0.1:3307/tgsocial_phase2 TEST_REDIS_URL=redis://127.0.0.1:6379 npm run test
npm run build
DATABASE_URL=mysql://tg:tgpass@127.0.0.1:3307/tgsocial_phase2 REDIS_URL=redis://127.0.0.1:6379 \
APP_ENV=production JWT_SECRET=<generate-32+-random> BOT_TOKEN=<botfather-token> \
TELEGRAM_WEBHOOK_SECRET=<random> MINI_APP_URL=https://staging.example.com ADMIN_TELEGRAM_IDS=<your-id> \
DB_POOL_SIZE=25 node apps/api/dist/server.js
curl localhost:3001/api/ready
node apps/api/scripts/telegram-check.mjs --apply   # with the same env exported
DATABASE_URL=mysql://… REDIS_URL=redis://… node apps/api/scripts/loadtest-sustained.mjs 250 60
```

**Summary statuses:** MariaDB **VERIFIED** · Redis **VERIFIED** · Backup/restore **VERIFIED** ·
Tests/builds **VERIFIED** (49/49) · Security fixes **VERIFIED** · Telegram live **BLOCKED** (no credentials) ·
S3 live bucket **NOT VERIFIED** · Sustained capacity ≥250 users **NOT VERIFIED** on production-like topology · Ubuntu deployment **IMPLEMENTED BUT NOT LIVE-VERIFIED**.
