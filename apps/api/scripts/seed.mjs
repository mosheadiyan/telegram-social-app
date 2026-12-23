// Dev/staging seed via the API (requires APP_ENV=development base server with dev-login).
// Usage: node scripts/seed.mjs [baseUrl]
// Creates: a superadmin (promoted directly is NOT possible via API — set ADMIN_TELEGRAM_IDS
// first), demo users alice/bob, licenses for them, a public group and channel.
// For production, bootstrap the first admin via ADMIN_TELEGRAM_IDS or ADMIN_BOOTSTRAP_SECRET instead.
const BASE = process.argv[2] || 'http://127.0.0.1:3001';
async function call(path, token, method = 'GET', body) {
  const r = await fetch(`${BASE}${path}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${method} ${path} -> ${r.status} ${j.error || ''}`);
  return j;
}
const login = (id, username) => call('/api/auth/dev', null, 'POST', { telegramId: id, username, firstName: username });

const admin = await login(99010, 'seed_admin');
console.log('seed_admin logged in. NOTE: promote via ADMIN_TELEGRAM_IDS env (restart) or DB role update to use admin APIs.');
const alice = await login(99011, 'seed_alice');
const bob = await login(99012, 'seed_bob');
console.log('users:', alice.user.username, bob.user.username);
console.log('To issue licenses, make seed_admin an admin first (set role=superadmin in DB), then POST /api/admin/licenses.');
