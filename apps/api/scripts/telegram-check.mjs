// Telegram Bot API readiness check.
// Read-only by default: getMe + getWebhookInfo. NEVER prints the token.
//   node scripts/telegram-check.mjs                 # getMe/getWebhookInfo only
//   node scripts/telegram-check.mjs --apply         # also setMyCommands, setChatMenuButton, setWebhook
// Env: BOT_TOKEN or TELEGRAM_BOT_TOKEN, TELEGRAM_BOT_USERNAME, TELEGRAM_WEBHOOK_SECRET, MINI_APP_URL
// Load local .env if present (values never printed) for missing vars only.
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
for (const p of ['.env', 'apps/api/.env']) {
  if (!existsSync(p)) continue;
  for (const line of readFileSync(p, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Z_]+)=(.*)$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
  }
  break;
}
const TOKEN = process.env.BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN || '';
const APPLY = process.argv.includes('--apply');
if (!TOKEN) {
  console.log(JSON.stringify({ status: 'BLOCKED', reason: 'No BOT_TOKEN/TELEGRAM_BOT_TOKEN in environment. Live Telegram verification cannot be performed.' }, null, 2));
  process.exit(2);
}
const api = async (method, body) => {
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return r.json().catch(() => ({ ok: false, description: `HTTP ${r.status}` }));
};
const out = {};
const me = await api('getMe');
out.getMe = me.ok ? { id: me.result.id, username: me.result.username, can_join_groups: me.result.can_join_groups } : { error: me.description };
const wh = await api('getWebhookInfo');
out.getWebhookInfo = wh.ok ? { url: wh.result.url || '(not set)', has_custom_certificate: wh.result.has_custom_certificate, pending_update_count: wh.result.pending_update_count, drop_allowed_updates: wh.result.drop_allowed_updates } : { error: wh.description };
if (APPLY) {
  const miniAppUrl = process.env.MINI_APP_URL || '';
  const username = (process.env.TELEGRAM_BOT_USERNAME || '').replace(/^@/, '');
  out.setMyCommands = await api('setMyCommands', { commands: [{ command: 'start', description: 'Open the Mini App' }, { command: 'help', description: 'Help' }, { command: 'app', description: 'Open the Mini App' }] });
  out.setChatMenuButton = miniAppUrl ? await api('setChatMenuButton', { menu_button: { type: 'web_app', text: 'Open App', web_app: { url: miniAppUrl } } }) : { skipped: 'MINI_APP_URL not set' };
  // Webhook lives on the API host, NOT the Mini App (frontend) host.
  const webhookUrl = process.env.TELEGRAM_WEBHOOK_URL || (process.env.API_URL ? `${process.env.API_URL.replace(/\/$/, '')}/telegram/webhook` : '');
  out.setWebhook = (webhookUrl && process.env.TELEGRAM_WEBHOOK_SECRET) ? await api('setWebhook', { url: webhookUrl, secret_token: process.env.TELEGRAM_WEBHOOK_SECRET, drop_pending_updates: false }) : { skipped: 'TELEGRAM_WEBHOOK_URL or API_URL + TELEGRAM_WEBHOOK_SECRET not set' };
  if (username) out.botUsernameEnvMatches = username === me.result?.username;
}
console.log(JSON.stringify(out, null, 2));
