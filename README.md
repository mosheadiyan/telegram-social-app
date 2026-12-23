# Telegram Social Mini App

A Telegram-only social platform that runs entirely inside a Telegram Mini App:
private chat, groups, channels, discover, profiles, notifications and a full
admin dashboard — **free for activated users, no subscriptions, no payments**.
A one-time License Key gates activation (one key → one Telegram account).

```
BotFather bot → Mini App button ──► React Mini App (apps/web)
                                        │  initData (HMAC-validated server-side)
                                        ▼
                                  Fastify API (apps/api) ──► Drizzle DB
                                        │  Socket.IO realtime
                                        └──► Telegram Bot API (webhook + notifications)
```

## Quick start (local)

```bash
npm install
cp .env.example .env        # fill BOT_TOKEN etc. (see below); APP_ENV=development
npm run db:migrate          # apply Drizzle migrations → apps/api/data/app.db
npm run dev                  # API http://localhost:3001 + Web http://localhost:5173
```

Open http://localhost:5173 in a browser → **“Enter with development account”**
(dev-only; disabled when `APP_ENV=production`). To test the full flow you need
an admin: log in once, then promote yourself — easiest is to set
`ADMIN_TELEGRAM_IDS=<your numeric Telegram id>` in `.env` **before** first
login (that account becomes `superadmin`), or call
`POST /api/admin/bootstrap` with `{"secret":"<ADMIN_BOOTSTRAP_SECRET>"}` and your
Bearer token. Then open the **Admin** tab → generate a license → copy the raw
key (shown once) → log out → log back in → activate it on the license screen.

To talk to a second account, use a different `telegramId` in the dev login
(the UI dev login uses `1000001`; change the payload in `apps/web/src/App.tsx`
`devLogin()` temporarily, or call `POST /api/auth/dev` with curl).

## Telegram setup (BotFather)

1. Talk to [@BotFather](https://t.me/BotFather) → `/newbot` → copy the **Bot Token** → `.env: BOT_TOKEN`.
2. `/mybots` → your bot → **Bot Settings → Menu Button** → set URL to your Mini App URL (`MINI_APP_URL`, must be HTTPS in production).
3. `/setmenubutton` / Web App: use `/newapp` (or Bot Settings → Configure Mini App) and point it at the same URL so the bot profile has an “Open App” button.
4. Webhook: `curl "https://api.telegram.org/bot<BOT_TOKEN>/setWebhook?url=https://YOUR_DOMAIN/telegram/webhook&secret_token=<TELEGRAM_WEBHOOK_SECRET>"`
   The server verifies `X-Telegram-Bot-Api-Secret-Token` on every webhook call and answers `/start` with a welcome message + **Open Mini App** button.
5. Local testing without HTTPS: use a tunnel (e.g. `cloudflared tunnel --url http://localhost:5173` or ngrok) and use that URL as `MINI_APP_URL`. Telegram Web Apps require HTTPS outside desktop test clients.

## Environment variables

See [`.env.example`](.env.example): `BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`,
`TELEGRAM_BOT_USERNAME`, `MINI_APP_URL`, `DATABASE_URL`, `REDIS_URL`,
`JWT_SECRET` (≥32 random chars), `STORAGE_ENDPOINT/BUCKET/ACCESS_KEY/SECRET_KEY/PUBLIC_URL`,
`ADMIN_BOOTSTRAP_SECRET`, `ADMIN_TELEGRAM_IDS`, `APP_ENV`, `API_PORT`, `WEB_ORIGIN`, `UPLOAD_DIR`, `MAX_UPLOAD_MB`.

## Scripts

| Command | What |
|---|---|
| `npm run dev` | API (tsx watch) + Web (Vite) together |
| `npm run build` | TypeScript API build + Vite web build |
| `npm run test` | Vitest suite (21 tests) |
| `npm run typecheck` | API + Web `tsc --noEmit` (both pass) |
| `npm run db:generate` | Drizzle: schema → migration SQL |
| `npm run db:migrate` | Apply migrations to `DATABASE_URL` |

## Docs

[ARCHITECTURE.md](ARCHITECTURE.md) · [DATABASE.md](DATABASE.md) · [API.md](API.md) · [SECURITY.md](SECURITY.md) · [DEPLOYMENT.md](DEPLOYMENT.md) · [TESTING.md](TESTING.md)

## Production status (Phase 2)

- **MariaDB 10.11 is the production database** and is fully wired: Drizzle `mysql-core`
  schema (`src/db/schema.mysql.ts`), generated migrations (`drizzle-mysql/`), `mysql2`
  connection pool, row-locked (`SELECT … FOR UPDATE`) license activation. Verified against a
  **real MariaDB 10.11.20** instance (migrations create all 25 tables; full flows, concurrent
  activation and rollback tested). SQLite remains an optional zero-config dev adapter
  (`DATABASE_URL=file:...`).
- **Redis is integrated** when `REDIS_URL` is set: Socket.IO Redis adapter (cross-instance
  broadcast, tested with two live instances), Redis presence + typing state, distributed
  rate limiting. Without it the app runs single-instance with in-memory fallbacks.
- **Media is private:** local attachments require a licensed session token and
  conversation/group/channel membership; S3 objects use 1-hour presigned GET URLs.
- **Storage:** S3 signed PUT when `STORAGE_*` is set, otherwise local disk (`UPLOAD_DIR`).
- No end-to-end encryption is claimed (TLS only).
- **Telegram live integration is NOT claimed as verified** — no real bot was available in
  the build environment; see `TELEGRAM-PRODUCTION.md` manual checklist.
