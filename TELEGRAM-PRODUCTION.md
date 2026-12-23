# Telegram Live Integration — Production Checklist

Automated parts are implemented and tested (`/api/auth/telegram`, webhook secret,
`/start` handler). The items marked **manual** require your BotFather/bot-token
credentials — they cannot be verified from CI and no live bot was available in
the build environment. **Live Telegram integration is therefore NOT claimed as
verified** until every manual box is checked against a real bot.

## Automated (verified in tests)
- [x] `initData` validation: official HMAC procedure, tamper/stale rejection, account creation from signed payload (tests).
- [x] Webhook secret: wrong `X-Telegram-Bot-Api-Secret-Token` → 401, correct → accepted (tests).
- [x] `/start` → welcome message with `web_app` “Open Mini App” button (code-reviewed; Bot API call is best-effort when `BOT_TOKEN` set).
- [x] License activation inside the Mini App uses the validated Telegram identity (never a client-supplied id).
- [x] No hardcoded tokens; secrets read from env; production boot refuses placeholder/short `JWT_SECRET` (tested).
- [x] Dev-login disabled unless `APP_ENV=development` (tested path).

## Manual (requires real credentials)
- [ ] Create bot via @BotFather; set `BOT_TOKEN` in `.env` (never commit it).
- [ ] Set Menu Button / Mini App URL to `https://YOUR_DOMAIN` (BotFather → Bot Settings → Menu Button; and `/newapp` for the profile “Open App” button).
- [ ] Register webhook: `setWebhook?url=https://YOUR_DOMAIN/telegram/webhook&secret_token=<TELEGRAM_WEBHOOK_SECRET>`.
- [ ] Open the bot in Telegram Android/iOS/Desktop → tap **Open Mini App** → confirm auto sign-in (no dev login visible).
- [ ] Generate a license in Admin, activate it in Telegram, send a DM to a second account.
- [ ] Confirm bot `/start` reply arrives and DM notifications reach the bot chat.
- [ ] Set `ADMIN_TELEGRAM_IDS` to your numeric ID **before** first production login (becomes superadmin), then remove/rotate bootstrap secrets.

## Common failures
- `BOT_TOKEN is not configured` → env missing on the server process (systemd `EnvironmentFile`).
- Mini App blank/403 → URL must be HTTPS with a valid certificate; `MINI_APP_URL` must match the served domain.
- Webhook 401 → secret mismatch between BotFather `secret_token` and `.env`.
- Users can’t receive DM notifications in Telegram → they must have pressed `/start` in the bot first (Bot API limitation).
