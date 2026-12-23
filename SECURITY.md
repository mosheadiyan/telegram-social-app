# Security

## Implemented (Phase 1 + Phase 2 hardening)

- **Telegram initData validation** — official procedure (`lib.ts`): `WebAppData` HMAC,
  sorted data-check-string, constant-time compare, `auth_date` freshness. Identity comes only
  from the validated payload.
- **Secrets server-side only**; production boot **fails fast** (`validateEnv`) on a placeholder/short
  `JWT_SECRET`, missing `BOT_TOKEN`/`TELEGRAM_WEBHOOK_SECRET`, non-HTTPS `MINI_APP_URL`, or no admin
  bootstrap path. Webhook secret verified (`X-Telegram-Bot-Api-Secret-Token` → 401 on mismatch, tested).
- **Sessions** — HS256 JWT + SHA-256 hash row in `user_sessions` (revocable, expiry enforced);
  suspended accounts rejected everywhere.
- **Licenses** — SHA-256-hashed keys (+prefix), raw key shown once and never returned; activation is
  transactional (MariaDB `SELECT … FOR UPDATE`; SQLite sync tx) — **concurrent-activation tested
  (5 racers → exactly 1 success)** on both engines. Revoked/expired ⇒ HTTP 403 **and live sockets are
  disconnected immediately** (`disconnectUserSockets` on revoke/suspend/group kick-ban; tested over a
  real Socket.IO connection). Activation/auth rate-limited (Redis-backed when configured).
- **Authorization (IDOR)** — membership/role checks on every DM/group/channel operation; socket rooms
  are joined server-side from DB memberships only. Removed group members lose REST access instantly
  (tested); banned users cannot rejoin via join endpoint or invite (tested); only channel
  owner/admin can publish (tested).
- **Private media (Phase 2 fix)** — `/uploads/:file` previously served files anonymously. Now requires
  a valid licensed session (Bearer or `?token=` for media tags) **and** ownership or membership of the
  conversation/group/channel the attachment belongs to (tested: member 200 / outsider 403 / anon 401).
  S3 objects are served with 1-hour presigned GET URLs, never public links. Uploads enforce size cap
  and MIME allowlist; attachment linking verifies ownership for every attachment id.
- **Pagination** — DB-level cursor/limit (`limit+1`) on DM/group/channel-post lists (no full-table
  loads; overlap-free paging tested).
- **RBAC + audit logs** for all admin actions; Zod validation on all inputs.
- **Dev auth** compiled to 403 unless `APP_ENV=development`.

## Audit findings fixed in Phase 2
1. Public `/uploads/*` access → authenticated + membership-checked (above).
2. Kicked/revoked users kept live sockets → server-side socket eviction.
3. In-memory pagination (load-all then slice) → SQL cursor pagination.
4. `PATCH` with all-undefined fields threw in Drizzle → undefined-filtered SET objects.
5. Session insert was fire-and-forget on a lazy builder (never executed) → awaited.
6. Attachment linking only linked the first attachment → all ids, ownership-checked.
7. No production env validation → fail-fast `validateEnv` (tested).

## Limitations (honest)
- **No E2EE** — TLS in transit only; messages are stored server-side.
- **Telegram live integration unverified** — no real bot/token in the build environment;
  see `TELEGRAM-PRODUCTION.md`. Code paths are test-verified with correctly signed payloads.
- Rate limiting/presence fall back to in-memory when `REDIS_URL` is unset (single instance only).
- MariaDB auth: connections use `mysql_native_password` accounts; `allowPublicKeyRetrieval` is
  enabled **only for localhost** targets — use TLS (`ssl`/`ssl-mode` in the MariaDB URL via
  `mysql2` options) or a private network for remote databases.
- Bot notifications are best-effort and require the user to have run `/start`.
