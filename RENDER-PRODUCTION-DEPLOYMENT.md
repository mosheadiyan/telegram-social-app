# Render Production Deployment — Telegram Social Platform

Deployed **live on Render (free tier)** from GitHub fork `mrbigbird96-maker/telegram-social-app`
(source of truth: `mosheadiyan/telegram-social-app`, public; fork via GitHub UI **Sync fork** button
after each push to origin — Render public-URL Blueprint does not auto-deploy on origin pushes).

Statuses: **VERIFIED** (executed) · **IMPLEMENTED BUT NOT LIVE-VERIFIED** · **BLOCKED** · **NOT VERIFIED**.

## 1. Render architecture (as deployed)
| Service | Type | URL | Status |
|---|---|---|---|
| `tg-api` | Web service, Docker (`Dockerfile.api`), free plan, Oregon | https://tg-api-njmb.onrender.com | **VERIFIED** deployed; `/api/health` + `/api/ready` return 200 `{db:true, redis:true, dialect:"mysql"}` (cold start ≈50 s after spin-down) |
| `tg-frontend` | Static site (Vite build, SPA rewrite) | https://tg-frontend-gzfu.onrender.com | **VERIFIED** deployed; bundle contains correct `VITE_API_URL` (checked in served JS) |
| `tg-redis` | Render Key Value free (Valkey 8, Redis-compatible), internal-only (`ipAllowList: []`) | internal | **VERIFIED** available; API logs “Socket.IO Redis adapter enabled” in Docker smoke; readiness pings Redis OK |
| MariaDB 10.11 | **Co-located inside `tg-api` container** on localhost:3306 (datadir `/data/mysql`) | internal | **VERIFIED** (init + 25 tables created on fresh DB in Docker smoke; `/api/ready` db:true live) |

Why co-located: **Render free web services cannot receive private-network connections**, so a separate
free MariaDB web service is unreachable from the API (proven live: `ENOTFOUND tg-mariadb[.internal]`).
A paid MariaDB private service ($7/mo+) would be the clean production topology — see §10.

Blueprint: `render.yaml` (validated by Render at apply; one fix was required — `maxShutdownDelaySeconds`
is unsupported on free tier and was removed; Node pinned to 22 via `.node-version` because Render's
default Node 26 breaks `better-sqlite3` compilation — found via failed first deploys, then fixed).

## 2. Services required / plan summary
API (free Docker web), Frontend (static, free), Key Value (free 25 MB), MariaDB (in-container).
All 49 tests still pass locally (43 passed + 6 gated skipped on SQLite; 49/49 with MariaDB+Redis env).

## 3. Database hosting decision
- **Chosen (free):** MariaDB 10.11 co-located in the API container. ⚠️ **Data is on the container
  filesystem — lost on redeploy/restart.** This is a staging/demo-grade tradeoff, explicitly accepted.
- Rejected: separate free web service (unreachable — see above); PostgreSQL (out of scope, MariaDB kept).
- Production upgrade path: MariaDB private service (paid, `type: pserv`, persistent disk at
  `/var/lib/mysql`, ~$7/mo + $0.25/GB disk) **or** external managed MariaDB with TLS; then set
  `DB_HOST`/`DB_PASSWORD` accordingly (compose logic in `src/config.ts` supports both shapes).
- 25-table schema, pooling (`DB_POOL_SIZE=10`), row-locked license activation: preserved, migrations
  run automatically at API startup.

## 4. Redis configuration
Render Key Value free (Valkey 8), internal-only. `REDIS_URL` wired via Blueprint `fromService`
`connectionString`. Socket.IO Redis adapter + presence + distributed rate limiting active
(readiness `redis:true` live). Free Key Value is in-memory only (no persistence) — acceptable:
presence/typing are ephemeral by design; sessions are DB-backed.

## 5. Environment variables (Render `tg-api`)
| Var | Source | Status |
|---|---|---|
| `NODE_ENV` / `APP_ENV` | `production` (literal) | VERIFIED |
| `JWT_SECRET` | `generateValue` | VERIFIED (set by Render) |
| `BOT_TOKEN` | entered in dashboard (user-supplied, never committed) | VERIFIED (`getMe` live) |
| `TELEGRAM_BOT_USERNAME` | `PrimeZempire_bot` | VERIFIED |
| `TELEGRAM_WEBHOOK_SECRET` | entered in dashboard = local `.env` value | VERIFIED (live webhook 401 bad / 200 good) |
| `MINI_APP_URL` | `https://tg-frontend-gzfu.onrender.com` | VERIFIED |
| `WEB_ORIGIN` | frontend URL (CORS) | VERIFIED |
| `ADMIN_TELEGRAM_IDS` | **blank** — set your numeric Telegram ID in dashboard, then re-login in Mini App to become superadmin | NOT VERIFIED (pending user ID) |
| `ADMIN_BOOTSTRAP_SECRET` | `generateValue` (viewable in dashboard Environment) | alternative admin path via `POST /api/admin/bootstrap` |
| `MARIADB_PASSWORD` | `generateValue` (co-located DB init + API login) | VERIFIED |
| `DB_HOST/USER/NAME/PORT`, `DB_POOL_SIZE` | `127.0.0.1 / tg / tgsocial / 3306 / 10` | VERIFIED |
| `REDIS_URL` | fromService Key Value | VERIFIED |
| `VITE_API_URL` (frontend) | `https://tg-api-njmb.onrender.com` | VERIFIED in served bundle |
| `STORAGE_*` | **not set** — see §8 | BLOCKED (no S3 credentials provided) |

## 6. Deployment instructions (reproduce / update)
Bot-token/secret values live only in: local gitignored `.env` and the Render dashboard. Never commit `.env`.
```bash
# 1. code changes → push origin (mosheadiyan), then GitHub UI: fork repo → Sync fork
git add -A && git commit -m "..." && git push
# 2. Render dashboard → tg-api / tg-frontend → Manual Deploy → Deploy latest commit
#    (or Blueprint "Manual sync" to apply render.yaml changes first)
# 3. verify
curl https://tg-api-njmb.onrender.com/api/ready   # first call after idle may take ~50s (spin-down wake)
node apps/api/scripts/telegram-check.mjs          # getMe + getWebhookInfo (read-only)
```

## 7. Telegram integration — VERIFIED live (2026-12-23)
- `getMe` → bot valid (`@PrimeZempire_bot`) ✓
- `setMyCommands` (/start, /help, /app) ✓ · `setChatMenuButton` (web_app → frontend URL) ✓
- `setWebhook` → `https://tg-api-njmb.onrender.com/telegram/webhook` with secret token ✓
  (`getWebhookInfo` confirms URL; an initial wrong-host registration to the frontend was caught and corrected)
- Live webhook endpoint: wrong secret → **401**, correct secret → **200** ✓
- Still needs the owner in Telegram: press **/start**, open the Mini App (menu button), sign-in is
  automatic via initData; then set `ADMIN_TELEGRAM_IDS` (above), generate a license in Admin, activate it.
  Revoked/suspended rejection paths are test-verified locally (Phase 2/3 suites).

## 8. Media storage — BLOCKED for persistence
No S3-compatible credentials were provided, so `STORAGE_*` is unset and uploads fall back to the
container filesystem (`/uploads`, membership-authorized): **files are lost on redeploy/restart** and
the MariaDB datadir has the same caveat. Code paths (signed PUT upload, 1-hour presigned GET download,
ownership/membership checks, MIME/size limits, rate limit, orphan cleanup) are implemented and
locally tested; configure any S3-compatible bucket (`STORAGE_ENDPOINT/BUCKET/ACCESS_KEY/SECRET_KEY`,
optional `STORAGE_PUBLIC_URL`) in the dashboard to make media durable. **NOT VERIFIED** against a real bucket.

## 9. Backup and restore
- MariaDB (co-located, ephemeral): `deploy/backup.sh`/`restore.sh` logic verified locally on MariaDB 10.11
  (Phase 3: exact-count restore). On Render free tier there is no shell/cron access to the running
  container filesystem between deploys, so automated backups are **NOT VERIFIED** in this topology —
  another reason the ephemeral DB is staging-grade only. Render dashboard also offers paid disk snapshots
  only on paid plans/persistent disks.
- Before any redeploy that changes the DB schema, export data first (Render Shell on the service).

## 10. Performance limitations (honest)
Phase-3 sustained measurements (local rig): 100 users healthy, 250 degraded, 500+ saturated.
On Render **free** plans add: 0.1 CPU, 512 MB RAM, spin-down cold starts (~50 s), single instance.
**Do not claim 250+ concurrent users.** Upgrade path when needed: API `1c-2g` ($25), MariaDB private
service ($7 + disk), Key Value 256 MB ($10) ≈ **$44.50/mo**; minuscule first step is MariaDB pserv only.

## 11. Estimated monthly cost (current deployment)
**$0** — free web service (API), free static site, free Key Value (25 MB). Bandwidth/build-minute
free allowances apply; spin-down after ~15 min idle.

## 12. Rollback procedure
1. Dashboard → service → Deploys → previous successful deploy → **Rollback** (Render keeps prior deploys).
2. Or revert git: push a revert commit to origin, Sync fork, Manual Deploy latest commit.
3. DB note: co-located MariaDB data does not survive redeploys — rollback does not restore data.

## 13. Remaining risks
1. **Ephemeral data** (MariaDB + uploads in container FS) — any redeploy/restart wipes users/licenses/messages. Treat as staging until §3/§8 upgrades.
2. Free-tier spin-down latency and 512 MB RAM ceiling; single instance (no HA).
3. `ADMIN_TELEGRAM_IDS` unset → finish admin setup (§5) before handing out licenses.
4. Fork-based deploy path requires manual **Sync fork** after each origin push (no auto-deploy webhooks on the fork via public-URL Blueprint).
5. No S3 bucket → media persistence blocked (§8). No automated backups on free tier (§9).
6. Sustained-load capacity on Render hardware not measured (would burn free instances); re-run
   `scripts/loadtest-sustained.mjs` against a paid staging instance before scaling claims.

## Hotfix 2026-12-23 — production auth 500 ("Server error" in Mini App)
**Root cause (reproduced live before fixing):** `users.telegram_id` was MariaDB `INT` (signed 32-bit,
max 2,147,483,647) but real Telegram user IDs exceed that (e.g. 9.9e9) → `ER_DATA_TOO_LONG (1264)` on
first mutating login → generic production 500. Fake initData returned 401 (signature check precedes DB),
which is why health checks looked fine. **Fix:** `telegram_id` → `BIGINT` (migration `0002_romantic_viper`),
regression-tested on real MariaDB with a 9,211,119,569 ID.
**Second bug found by live re-probe:** same-second re-logins produced identical JWTs colliding on
`user_sessions_token_hash_unique` → 500. **Fix:** random `jti` per token + tolerant session insert.
**Third edge hardened:** username-unique collision on login now falls back to `username=null` instead of 500.
**Frontend:** auth failures now show specific guidance (401 reopen / 503 config / 5xx retry) instead of raw text.
Deployed (API Docker + frontend): signed big-ID probe against production went 500 → **200** (twice in a row),
small-ID username-collision probe → **200** with fallback. Unlicensed probe accounts correctly land on the
license-activation path (`licensed:false`). Tests: **52/52** (49 preserved + bigint + jti + collision regressions).

**Summary statuses:** Render services live **VERIFIED** · MariaDB (co-located) **VERIFIED** (ephemeral) ·
Redis **VERIFIED** · Telegram live (getMe/commands/menu/webhook/secret) **VERIFIED** · Frontend/API wiring **VERIFIED** ·
S3 media persistence **BLOCKED** · Automated backups on Render **NOT VERIFIED** · Admin bootstrap **IMPLEMENTED BUT NOT LIVE-VERIFIED** (pending owner's Telegram ID).
