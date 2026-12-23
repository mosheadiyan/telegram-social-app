// Sustained load test: N licensed users, real Socket.IO messaging (DM pairs +
// one shared group + one channel), typing, REST pagination, staggered reconnects.
// Samples server metrics (admin endpoint), MariaDB threads and Redis INFO during the run.
// Usage: DATABASE_URL=mysql://... REDIS_URL=redis://... node scripts/loadtest-sustained.mjs <users> <seconds> [baseUrl]
import { io as ioClient } from 'socket.io-client';
import mysql from 'mysql2/promise';
import Redis from 'ioredis';

const USERS = Number(process.argv[2] || 100);
const SECONDS = Number(process.argv[3] || 60);
const BASE = process.argv[4] || 'http://127.0.0.1:3001';
if (!process.env.DATABASE_URL) { console.error('DATABASE_URL (mysql) required for admin promotion'); process.exit(1); }

const call = async (path, token, method = 'GET', body) => {
  const r = await fetch(`${BASE}${path}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${method} ${path} ${r.status} ${j.error || ''}`);
  return j;
};
async function batch(items, size, fn) { const out = []; for (let i = 0; i < items.length; i += size) { const chunk = items.slice(i, i + size); out.push(...await Promise.all(chunk.map(fn))); } return out; }
const pct = (a, p) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]); };

// --- setup: admin + users + licenses ---
const pool = mysql.createPool(process.env.DATABASE_URL);
const admin = await call('/api/auth/dev', null, 'POST', { telegramId: 99002, username: 'load_admin', firstName: 'A' });
await pool.query("UPDATE users SET role='superadmin' WHERE telegram_id=99002");
const tSetup = Date.now();
const users = await batch(Array.from({ length: USERS }, (_, i) => i), 50, async (i) => {
  const u = await call('/api/auth/dev', null, 'POST', { telegramId: 200000 + i, username: `load${i}`, firstName: `L${i}` });
  return { idx: i, id: u.user.id, token: u.token };
});
users.sort((a, b) => a.idx - b.idx);
const keys = [];
for (let i = 0; i < USERS; i += 100) { const r = await call('/api/admin/licenses', admin.token, 'POST', { count: Math.min(100, USERS - i), lifetime: true }); keys.push(...r.keys); }
await batch(users.map((u, i) => ({ u, k: keys[i] })), 50, async ({ u, k }) => { try { await call('/api/licenses/activate', u.token, 'POST', { key: k }); } catch (e) { if (!/409|already/.test(e.message)) throw e; } });
// DM pairs (0-1, 2-3, ...)
const pairs = [];
for (let i = 0; i + 1 < USERS; i += 2) pairs.push([users[i], users[i + 1]]);
const convs = await batch(pairs, 50, async ([a, b]) => ({ a: a.idx, b: b.idx, id: (await call('/api/conversations', a.token, 'POST', { userId: b.id })).id }));
const convByUser = new Map(); convs.forEach((c) => { convByUser.set(c.a, c); convByUser.set(c.b, c); });
// shared group + channel (owner = user 0)
const group = await call('/api/groups', users[0].token, 'POST', { name: 'Load Group', description: 'sustained', isPublic: true, maxMembers: 5000 });
await batch(users.slice(1), 50, (u) => call(`/api/groups/${group.id}/join`, u.token, 'POST', {}).catch(() => ({})));
const channel = await call('/api/channels', users[0].token, 'POST', { name: 'Load Channel', description: 'sustained', isPublic: true });
await batch(users.slice(1), 50, (u) => call(`/api/channels/${channel.id}/subscribe`, u.token, 'POST', {}).catch(() => ({})));
console.log(JSON.stringify({ setup: 'done', users: USERS, setupMs: Date.now() - tSetup }));

// --- workload ---
const stats = { dmSent: 0, dmAckOk: 0, dmErr: 0, dmLat: [], typing: 0, groupSent: 0, groupOk: 0, channelPosts: 0, channelOk: 0, pages: 0, pageLat: [], pageErr: 0, disconnects: 0, reconnects: 0, connectFail: 0 };
const sockets = new Map();
async function connectUser(u) {
  const s = ioClient(BASE, { auth: { token: u.token }, transports: ['websocket'], reconnection: false });
  sockets.set(u.idx, s);
  await new Promise((res, rej) => { s.on('connect', res); s.on('connect_error', (e) => rej(e)); setTimeout(() => rej(new Error('connect timeout')), 20000); });
  return s;
}
const tConnect = Date.now();
const connResults = await Promise.allSettled(users.map((u) => connectUser(u)));
stats.connectFail = connResults.filter((r) => r.status === 'rejected').length;
const connectedUsers = users.filter((u) => sockets.get(u.idx)?.connected);
console.log(JSON.stringify({ socketsConnected: connectedUsers.length, connectFail: stats.connectFail, connectMs: Date.now() - tConnect }));

const timers = [];
const jitter = () => 1500 + Math.random() * 1000;
for (const u of connectedUsers) {
  let cycle = 0;
  const tick = async () => {
    const s = sockets.get(u.idx);
    if (!s?.connected) return;
    cycle++;
    try {
      if (cycle % 3 === 0) { s.emit('typing', { conversationId: convByUser.get(u.idx)?.id }); stats.typing++; }
      const conv = convByUser.get(u.idx);
      if (conv) {
        const t0 = performance.now();
        const ack = await s.timeout(10000).emitWithAck('message:send', { conversationId: conv.id, body: `load ${u.idx} ${cycle}` });
        stats.dmLat.push(performance.now() - t0); stats.dmSent++;
        if (ack?.ok) stats.dmAckOk++; else stats.dmErr++;
      }
      if (cycle % 10 === 0 && USERS > 1) {
        const ack = await s.timeout(10000).emitWithAck('message:send', { groupId: group.id, body: `group ${u.idx}` }).catch(() => null);
        stats.groupSent++; if (ack?.ok) stats.groupOk++;
      }
      if (cycle % 5 === 0 && conv) {
        const t0 = performance.now();
        try { await call(`/api/conversations/${conv.id}/messages?limit=30`, u.token); stats.pages++; stats.pageLat.push(performance.now() - t0); }
        catch { stats.pageErr++; }
      }
    } catch { stats.dmErr++; }
  };
  const iv = setInterval(() => { void tick(); }, jitter());
  iv.unref?.(); timers.push(iv);
  // staggered reconnect every ~45s
  if (SECONDS > 50) {
    const riv = setInterval(() => {
      void (async () => {
        const s = sockets.get(u.idx); if (!s) return;
        s.disconnect(); stats.disconnects++;
        try { sockets.delete(u.idx); await connectUser(u); stats.reconnects++; } catch { stats.connectFail++; }
      })();
    }, 45000 + u.idx * 7);
    riv.unref?.(); timers.push(riv);
  }
}
// channel publisher = user 0 every 12s
timers.push(setInterval(() => {
  void (async () => { try { await call(`/api/channels/${channel.id}/posts`, users[0].token, 'POST', { body: `announce ${Date.now()}` }); stats.channelPosts++; stats.channelOk++; } catch {} })();
}, 12000));

// metrics sampler
const redis = process.env.REDIS_URL ? new Redis(process.env.REDIS_URL, { lazyConnect: true }) : null;
if (redis) await redis.connect().catch(() => {});
const samples = [];
const sampler = setInterval(() => {
  void (async () => {
    try {
      const m = await call('/api/admin/metrics', admin.token);
      const [threads] = await pool.query("SHOW STATUS LIKE 'Threads_connected'");
      let rInfo = null;
      if (redis) { const info = await redis.info('memory'); const cm = await redis.info('clients'); rInfo = { used: (info.match(/used_memory_human:(\S+)/) || [])[1], clients: (cm.match(/connected_clients:(\d+)/) || [])[1] }; }
      samples.push({ t: new Date().toISOString(), rssMB: Math.round(m.memory.rss / 1048576), heapMB: Math.round(m.memory.heapUsed / 1048576), eldP95ms: m.eventLoopDelayMs.p95, socketClients: m.socketClients, dbThreads: threads[0]?.Value, redis: rInfo });
    } catch {}
  })();
}, 5000);
sampler.unref?.();

await new Promise((r) => setTimeout(r, SECONDS * 1000));
timers.forEach(clearInterval); clearInterval(sampler);
for (const s of sockets.values()) s.disconnect();
const summary = {
  users: USERS, seconds: SECONDS,
  dm: { sent: stats.dmSent, ackOk: stats.dmAckOk, err: stats.dmErr, perSec: Math.round((stats.dmSent / SECONDS) * 10) / 10, ackLatMs: { p50: pct(stats.dmLat, 50), p95: pct(stats.dmLat, 95), p99: pct(stats.dmLat, 99) } },
  typingSent: stats.typing, group: { sent: stats.groupSent, ok: stats.groupOk }, channelPosts: stats.channelOk,
  pagination: { ok: stats.pages, err: stats.pageErr, latMs: { p50: pct(stats.pageLat, 50), p95: pct(stats.pageLat, 95) } },
  disconnects: stats.disconnects, reconnects: stats.reconnects, connectFail: stats.connectFail,
  serverPeak: samples.length ? { rssMB: Math.max(...samples.map((s) => s.rssMB)), heapMB: Math.max(...samples.map((s) => s.heapMB)), eldP95ms: Math.max(...samples.map((s) => s.eldP95ms)), socketClients: Math.max(...samples.map((s) => s.socketClients || 0)), dbThreads: Math.max(...samples.map((s) => Number(s.dbThreads || 0))) } : null,
  redisLast: samples.length ? samples[samples.length - 1].redis : null,
};
console.log('SUSTAINED_RESULT ' + JSON.stringify(summary, null, 2));
await pool.end(); redis?.disconnect();
process.exit(0);
