// Prepare a licensed load-test user against a running server + MariaDB.
// Usage: DATABASE_URL=mysql://... node scripts/prepare-loadtest.mjs [baseUrl]
// Prints LOADTEST_TOKEN=... to stdout.
import mysql from 'mysql2/promise';
const BASE = process.argv[2] || 'http://127.0.0.1:3001';
const call = async (path, token, method = 'GET', body) => {
  const r = await fetch(`${BASE}${path}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${method} ${path} ${r.status} ${j.error || ''}`);
  return j;
};
const admin = await call('/api/auth/dev', null, 'POST', { telegramId: 99002, username: 'load_admin', firstName: 'A' });
const pool = mysql.createPool(process.env.DATABASE_URL);
await pool.query("UPDATE users SET role='superadmin' WHERE telegram_id=99002");
const user = await call('/api/auth/dev', null, 'POST', { telegramId: 99001, username: 'loadtester', firstName: 'Load' });
const gen = await call('/api/admin/licenses', admin.token, 'POST', { count: 1, lifetime: true });
const key = gen.keys[0];
await call('/api/licenses/activate', user.token, 'POST', { key });
// refresh session (role unchanged for user) — token already valid
console.log(`LOADTEST_TOKEN=${user.token}`);
await pool.end();
