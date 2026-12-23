# Architecture

Modular monolith (no microservices). One Fastify process serves REST + Socket.IO
+ the Telegram webhook; one React SPA is the Mini App.

```
telegram-social-app/
  apps/
    api/                    Fastify 5 + Socket.IO 4 + Drizzle ORM
      src/
        server.ts           entrypoint (listen)
        app.ts              createApp(): routes, services, socket, bot webhook
        config.ts           env loading + validation, dialect DB creation (pool/migrations)
        store.ts            Redis presence / rate-limiter / typing (memory fallback)
        lib.ts              Telegram initData validation, JWT (HS256), license keys/hashes
        db/schema.ts        Drizzle SQLite schema — 25 tables (dev adapter)
        db/schema.mysql.ts  Drizzle MariaDB/MySQL schema — same 25 tables (production)
      drizzle/              SQLite migrations · drizzle-mysql/ MariaDB migrations
      migrations/mysql/     reference MariaDB SQL (gen-mysql.mjs)
      scripts/              loadtest, seed, prepare-loadtest, dev-services (Docker rig)
      tests/app.test.ts     Vitest integration suite (21 tests)
    web/                    React 19 + Vite + TypeScript
      src/App.tsx           all screens (Chats/Groups/Channels/Discover/Profile/Admin)
      src/api.ts            fetch client (Bearer token), Telegram WebApp helpers
      src/i18n.ts           English / Myanmar strings
      src/styles.css        dark-navy theme, cyan+gold accents, light mode
  deploy/                   nginx.conf, telegram-social.service (systemd)
```

## Request / realtime flow

1. **Telegram auth:** Mini App sends `Telegram.WebApp.initData` →
   `POST /api/auth/telegram` → server recomputes the official HMAC
   (`WebAppData` secret from `BOT_TOKEN`, sorted `key=value` lines, constant-time
   compare, `auth_date` freshness) → upserts the user by `telegramId` → issues an
   HS256 JWT **and** stores its SHA-256 hash in `user_sessions` (revocable).
   The frontend never supplies a trusted user id.
2. **License gate (backend middleware):** every social route uses
   `requireLicensed`, which checks a non-expired `active` license is bound to the
   user. Expired/revoked/suspended ⇒ blocked immediately (also enforced on the
   Socket.IO handshake). Activation is a single Drizzle transaction
   (`activateLicenseTx`): find by key **hash**, state checks, bind user, insert
   `licenseActivations` — duplicates/expiry/revocation reject atomically.
3. **Realtime:** Socket.IO handshake re-verifies the JWT + license, joins
   `user:<id>`, `conv:<id>` (DMs), `group:<id>`, `channel:<id>` rooms **only for
   memberships in the DB** (no client-supplied room joins). Events:
   `message:send` (ack with persisted message), `typing`, `message:read`,
   plus server pushes `message`, `message:update`, `notification`, `post`,
   `group:members`, `presence`.
4. **Notifications:** DB rows in `notifications` + Socket.IO push + best-effort
   Telegram Bot API `sendMessage` to the user's `chat_id == telegramId`
   (respecting per-group/channel mute flags).
5. **Media:** `POST /api/uploads` (multipart, size + MIME allowlist: image/video/
   audio/pdf) → S3-compatible signed PUT when `STORAGE_*` is configured, else
   local disk under `UPLOAD_DIR`, served at `/uploads/:file`. Attachment rows are
   linked to a message/post when the message is created.

## Authorization model

- `authenticate` (JWT + live session + not suspended) → `requireLicensed`
  (social features) → `requireAdmin` / `requireModerator` (RBAC by `users.role`:
  `user < moderator < admin < superadmin`).
- Object-level checks on every read/write: DM membership, group membership
  (+ban/mute +role), channel subscription (+role for publish/pin/invites).
  Private groups/channels never leak via browse endpoints (`allowPublicBrowse`
  only for `isPublic` rows, and only metadata).

## Scaling notes (Phase 2 — implemented)

With `REDIS_URL` set: Socket.IO Redis adapter (cross-instance rooms/broadcasts — tested with two
live instances), presence in Redis (`presence:<uid>` TTL + `presence:users` set, merged into a local
cache), distributed fixed-window rate limiting, typing keys with 3 s TTL. Without Redis everything
falls back to in-process state (single instance). MariaDB pool (`DB_POOL_SIZE`) + keep-alive;
license activation locks the license row (`FOR UPDATE`). Measured load results: see `TESTING.md`.
