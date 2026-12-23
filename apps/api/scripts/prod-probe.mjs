// Signed prod-auth probe: creates initData for a synthetic user with a >2^31 telegram ID
// and POSTs it to the production API. Prints only status + safe fields.
import { readFileSync, existsSync } from 'node:fs';
import { signInitDataForTest } from '../dist/lib.js';
for (const p of ['.env', '../../.env']) { if (existsSync(p)) { for (const line of readFileSync(p, 'utf8').split(/\r?\n/)) { const m = line.match(/^([A-Z_]+)=(.*)$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim(); } break; } }
const TOKEN = process.env.BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN;
const BASE = process.env.PROD_API_URL || 'https://tg-api-njmb.onrender.com';
const tgId = Number(process.argv[2] || 9900000001);
const initData = signInitDataForTest({ id: tgId, username: 'probe_user', first_name: 'Probe' }, TOKEN);
const r = await fetch(`${BASE}/api/auth/telegram`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ initData }) });
const j = await r.json().catch(() => ({}));
console.log(JSON.stringify({ status: r.status, error: j.error || null, username: j.user?.username || null, telegramId: j.user?.telegramId || null, licensed: j.licensed ?? null, hasToken: !!j.token }));
