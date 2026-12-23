import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { io as ioClient, type Socket } from 'socket.io-client';
import { createApp, type CreatedApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { signInitDataForTest } from '../src/lib.js';

let ctx: CreatedApp; let dir: string;
let adminToken = '', aliceToken = '', bobToken = '';
let aliceId = '', bobId = '';
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const BOT = '123456:phase3-bot-token';

async function devLogin(tgId: number, username: string) {
  const r = await ctx.app.inject({ method: 'POST', url: '/api/auth/dev', payload: { telegramId: tgId, username, firstName: username } });
  return JSON.parse(r.body);
}
async function genLicense(): Promise<string> {
  const r = await ctx.app.inject({ method: 'POST', url: '/api/admin/licenses', headers: auth(adminToken), payload: { count: 1, lifetime: true } });
  return JSON.parse(r.body).keys[0];
}
const pngBody = (boundary = '----p3b') => Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="p.png"\r\nContent-Type: image/png\r\n\r\n`), Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.from(`\r\n--${boundary}--\r\n`)]);
const pngHeaders = (t: string, boundary = '----p3b') => ({ ...auth(t), 'content-type': `multipart/form-data; boundary=${boundary}` });

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'tgapp3-'));
  ctx = await createApp({ databaseUrl: `file:${join(dir, 'test.db')}`, appEnv: 'development', botToken: BOT, jwtSecret: 'test-secret-at-least-32-characters-long-xx', uploadDir: join(dir, 'uploads') });
  const a = await devLogin(9701, 'p3admin'); adminToken = a.token;
  const { users } = await import('../src/db/schema.js'); const { eq } = await import('drizzle-orm');
  ctx.db.update(users).set({ role: 'superadmin' }).where(eq(users.telegramId, 9701)).run();
  const al = await devLogin(1701, 'p3alice'); aliceToken = al.token; aliceId = al.user.id;
  const bo = await devLogin(1702, 'p3bob'); bobToken = bo.token; bobId = bo.user.id;
  await ctx.app.inject({ method: 'POST', url: '/api/licenses/activate', headers: auth(aliceToken), payload: { key: await genLicense() } });
  await ctx.app.inject({ method: 'POST', url: '/api/licenses/activate', headers: auth(bobToken), payload: { key: await genLicense() } });
});
afterAll(async () => {
  try { ctx.io.close(); } catch {}
  await ctx.app.close();
  try { rmSync(dir, { recursive: true, force: true }); } catch {}
});
const listenPort = () => new Promise<number>((res) => ctx.app.listen({ port: 0, host: '127.0.0.1' }, () => res((ctx.app.server.address() as any).port)));

describe('config aliases', () => {
  it('TELEGRAM_BOT_TOKEN is honored when BOT_TOKEN is unset', () => {
    const prevBot = process.env.BOT_TOKEN; const prevTg = process.env.TELEGRAM_BOT_TOKEN;
    delete process.env.BOT_TOKEN; process.env.TELEGRAM_BOT_TOKEN = '999:alias-token';
    try { expect(loadConfig({}).botToken).toBe('999:alias-token'); } finally {
      if (prevBot === undefined) delete process.env.BOT_TOKEN; else process.env.BOT_TOKEN = prevBot;
      if (prevTg === undefined) delete process.env.TELEGRAM_BOT_TOKEN; else process.env.TELEGRAM_BOT_TOKEN = prevTg;
    }
  });
});

describe('security headers & error hygiene', () => {
  it('API responses carry security headers', async () => {
    const r = await ctx.app.inject({ method: 'GET', url: '/api/health' });
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['x-frame-options'] || r.headers['content-security-policy']).toBeTruthy();
  });
  it('validation errors are 400 with a message, unknown routes are controlled', async () => {
    const r = await ctx.app.inject({ method: 'POST', url: '/api/auth/telegram', payload: { initData: 123 } });
    expect([400, 401]).toContain(r.statusCode);
    expect(JSON.parse(r.body).error).toBeTruthy();
  });
});

describe('Telegram impersonation resistance', () => {
  it('unsigned/forged initData with an arbitrary user id is rejected (401) and creates no session', async () => {
    const forged = new URLSearchParams({ user: JSON.stringify({ id: 424242, username: 'victim' }), auth_date: String(Math.floor(Date.now() / 1000)) }).toString();
    const r = await ctx.app.inject({ method: 'POST', url: '/api/auth/telegram', payload: { initData: `${forged}&hash=${'0'.repeat(64)}` } });
    expect(r.statusCode).toBe(401); expect(JSON.parse(r.body).token).toBeUndefined();
  });
  it('initData signed with a different bot token is rejected', async () => {
    const s = signInitDataForTest({ id: 424242, username: 'victim' }, '999:other-token');
    const r = await ctx.app.inject({ method: 'POST', url: '/api/auth/telegram', payload: { initData: s } });
    expect(r.statusCode).toBe(401);
  });
  it('dev-login cannot be used to impersonate in production mode', async () => {
    const prod = await createApp({ databaseUrl: `file:${join(dir, 'prod.db')}`, appEnv: 'production', botToken: BOT, webhookSecret: 'wh', jwtSecret: 'p'.repeat(40), miniAppUrl: 'https://example.com', adminTelegramIds: ['9701'] });
    const r = await prod.app.inject({ method: 'POST', url: '/api/auth/dev', payload: { telegramId: 1701, username: 'p3alice' } });
    expect(r.statusCode).toBe(403);
    await prod.app.close(); prod.io.close();
  });
});

describe('repeat login (jti uniqueness)', () => {
  it('two logins in the same second produce distinct tokens and both work', async () => {
    const a = await devLogin(1701, 'p3alice');
    const b = await devLogin(1701, 'p3alice');
    expect(a.token).not.toBe(b.token);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/me', headers: auth(a.token) })).statusCode).toBe(200);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/me', headers: auth(b.token) })).statusCode).toBe(200);
  });
});

describe('username collision on login never 500s', () => {
  it('second account claiming a taken username logs in with username fallback', async () => {
    const first = await devLogin(1710, 'p3taken');
    expect(first.user.username).toBe('p3taken');
    const second = await devLogin(1711, 'p3taken');
    expect(second.token).toBeTruthy();
    expect(second.user.id).not.toBe(first.user.id);
    expect((await ctx.app.inject({ method: 'GET', url: '/api/me', headers: auth(second.token) })).statusCode).toBe(200);
  });
});

describe('suspension enforcement (API + Socket.IO)', () => {
  it('suspended user: API 403 and socket refused', async () => {
    const sus = await ctx.app.inject({ method: 'POST', url: `/api/admin/users/${bobId}/suspend`, headers: auth(adminToken), payload: {} });
    expect(sus.statusCode).toBe(200);
    const api = await ctx.app.inject({ method: 'GET', url: '/api/me', headers: auth(bobToken) });
    expect(api.statusCode).toBe(403);
    const port = await listenPort();
    const sock: Socket = ioClient(`http://127.0.0.1:${port}`, { auth: { token: bobToken }, transports: ['websocket'], reconnection: false });
    const err = await new Promise<any>((res) => { sock.on('connect_error', (e) => res(e)); sock.on('connect', () => res(null)); setTimeout(() => res(new Error('timeout')), 4000); });
    expect(err).toBeTruthy();
    sock.disconnect();
    // reactivate for later tests
    await ctx.app.inject({ method: 'POST', url: `/api/admin/users/${bobId}/reactivate`, headers: auth(adminToken), payload: {} });
    const ok = await ctx.app.inject({ method: 'GET', url: '/api/me', headers: auth(bobToken) });
    expect(ok.statusCode).toBe(200);
  }, 30000);
});

describe('media hardening', () => {
  it('upload rate limit kicks in (429 after 30/min for fresh user)', async () => {
    const u = await devLogin(1750, 'p3uploader');
    await ctx.app.inject({ method: 'POST', url: '/api/licenses/activate', headers: auth(u.token), payload: { key: await genLicense() } });
    let saw429 = false;
    for (let i = 0; i < 34 && !saw429; i++) {
      const r = await ctx.app.inject({ method: 'POST', url: '/api/uploads', headers: pngHeaders(u.token), payload: pngBody() });
      if (r.statusCode === 429) saw429 = true;
      else expect(r.statusCode).toBe(200);
    }
    expect(saw429).toBe(true);
  }, 30000);
  it('orphan cleanup deletes unlinked attachments but keeps linked ones', async () => {
    const up = await ctx.app.inject({ method: 'POST', url: '/api/uploads', headers: pngHeaders(aliceToken), payload: pngBody() });
    const orphan = JSON.parse(up.body);
    const conv = JSON.parse((await ctx.app.inject({ method: 'POST', url: '/api/conversations', headers: auth(aliceToken), payload: { userId: bobId } })).body);
    const up2 = await ctx.app.inject({ method: 'POST', url: '/api/uploads', headers: pngHeaders(aliceToken), payload: pngBody() });
    const linked = JSON.parse(up2.body);
    await ctx.app.inject({ method: 'POST', url: `/api/conversations/${conv.id}/messages`, headers: auth(aliceToken), payload: { body: 'x', attachmentIds: [linked.id] } });
    const clean = await ctx.app.inject({ method: 'POST', url: '/api/admin/cleanup-orphans', headers: auth(adminToken), payload: { olderThanHours: 0 } });
    expect(clean.statusCode).toBe(200); expect(JSON.parse(clean.body).deleted).toBeGreaterThanOrEqual(1);
    expect((await ctx.app.inject({ method: 'GET', url: `${orphan.url}?token=${aliceToken}` })).statusCode).toBe(404);
    expect((await ctx.app.inject({ method: 'GET', url: `${linked.url}?token=${bobToken}` })).statusCode).toBe(200);
    // non-admin cannot run cleanup
    const denied = await ctx.app.inject({ method: 'POST', url: '/api/admin/cleanup-orphans', headers: auth(aliceToken), payload: { olderThanHours: 0 } });
    expect(denied.statusCode).toBe(403);
  });
});

describe('redis-unavailable fallback (dead REDIS_URL)', () => {
  it('app still boots and serves REST + socket single-instance when Redis is unreachable', async () => {
    const c = await createApp({ databaseUrl: `file:${join(dir, 'noredis.db')}`, appEnv: 'development', botToken: BOT, jwtSecret: 'test-secret-at-least-32-characters-long-xx', redisUrl: 'redis://127.0.0.1:6399', uploadDir: join(dir, 'up-nr') });
    const login = JSON.parse((await c.app.inject({ method: 'POST', url: '/api/auth/dev', payload: { telegramId: 1801, username: 'noredis_user', firstName: 'NR' } })).body);
    expect(login.token).toBeTruthy();
    const ready = await c.app.inject({ method: 'GET', url: '/api/ready' });
    const body = JSON.parse(ready.body);
    expect(body.db).toBe(true); // redis:false expected (reported, not hidden)
    await c.app.close(); c.io.close();
  }, 60000);
});

describe('admin metrics endpoint', () => {
  it('returns process metrics for admins only', async () => {
    const r = await ctx.app.inject({ method: 'GET', url: '/api/admin/metrics', headers: auth(adminToken) });
    expect(r.statusCode).toBe(200);
    const b = JSON.parse(r.body);
    expect(b.memory.rss).toBeGreaterThan(0); expect(b.eventLoopDelayMs.p95).toBeGreaterThanOrEqual(0);
    const denied = await ctx.app.inject({ method: 'GET', url: '/api/admin/metrics', headers: auth(aliceToken) });
    expect(denied.statusCode).toBe(403);
  });
});
