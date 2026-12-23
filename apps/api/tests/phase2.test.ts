import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { io as ioClient, type Socket } from 'socket.io-client';
import { createApp, type CreatedApp } from '../src/app.js';
import { validateEnv, loadConfig } from '../src/config.js';

let ctx: CreatedApp; let dir: string;
let adminToken = '', aliceToken = '', bobToken = '', carolToken = '';
let aliceId = '', bobId = '', carolId = '';
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
async function devLogin(tgId: number, username: string) {
  const r = await ctx.app.inject({ method: 'POST', url: '/api/auth/dev', payload: { telegramId: tgId, username, firstName: username } });
  return JSON.parse(r.body);
}
async function genLicense(): Promise<string> {
  const r = await ctx.app.inject({ method: 'POST', url: '/api/admin/licenses', headers: auth(adminToken), payload: { count: 1, lifetime: true } });
  return JSON.parse(r.body).keys[0];
}
async function activate(token: string, key: string) {
  return ctx.app.inject({ method: 'POST', url: '/api/licenses/activate', headers: auth(token), payload: { key } });
}
function listenPort(c: CreatedApp): Promise<number> {
  return new Promise((res) => c.app.listen({ port: 0, host: '127.0.0.1' }, () => res((c.app.server.address() as any).port)));
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'tgapp2-'));
  ctx = await createApp({ databaseUrl: `file:${join(dir, 'test.db')}`, appEnv: 'development', botToken: '123:bot', webhookSecret: 'whsecret', jwtSecret: 'test-secret-at-least-32-characters-long-xx', uploadDir: join(dir, 'uploads') });
  const a = await devLogin(9101, 'p2admin'); adminToken = a.token;
  const { users } = await import('../src/db/schema.js'); const { eq } = await import('drizzle-orm');
  ctx.db.update(users).set({ role: 'superadmin' }).where(eq(users.telegramId, 9101)).run();
  const al = await devLogin(1101, 'p2alice'); aliceToken = al.token; aliceId = al.user.id;
  const bo = await devLogin(1102, 'p2bob'); bobToken = bo.token; bobId = bo.user.id;
  const ca = await devLogin(1103, 'p2carol'); carolToken = ca.token; carolId = ca.user.id;
  await activate(aliceToken, await genLicense());
  await activate(bobToken, await genLicense());
  await activate(carolToken, await genLicense());
});
afterAll(async () => { await ctx.app.close(); ctx.io.close(); try { rmSync(dir, { recursive: true, force: true }); } catch {} });

describe('production environment validation', () => {
  it('rejects placeholder/short JWT secret and missing bot token in production', () => {
    expect(() => validateEnv(loadConfig({ appEnv: 'production', jwtSecret: 'dev-only-change-me-secret-at-least-32-characters-long', botToken: '', webhookSecret: '', miniAppUrl: 'http://x', adminTelegramIds: [] }))).toThrow(/Production environment validation failed/);
  });
  it('accepts a properly configured production env', () => {
    const issues = validateEnv(loadConfig({ appEnv: 'production', jwtSecret: 'x'.repeat(40), botToken: '123:abc', webhookSecret: 's3cret', miniAppUrl: 'https://app.example.com', adminTelegramIds: ['42'] }));
    expect(issues.length).toBe(0);
  });
  it('createApp refuses to boot in production with an insecure JWT secret', async () => {
    await expect(createApp({ appEnv: 'production', jwtSecret: 'short', databaseUrl: `file:${join(dir, 'prod.db')}` })).rejects.toThrow(/Production environment validation failed/);
  });
});

describe('telegram webhook validation', () => {
  it('rejects wrong webhook secret (401)', async () => {
    const r = await ctx.app.inject({ method: 'POST', url: '/telegram/webhook', headers: { 'x-telegram-bot-api-secret-token': 'wrong' }, payload: { message: { text: '/start', chat: { id: 1 } } } });
    expect(r.statusCode).toBe(401);
  });
  it('accepts correct secret', async () => {
    const r = await ctx.app.inject({ method: 'POST', url: '/telegram/webhook', headers: { 'x-telegram-bot-api-secret-token': 'whsecret' }, payload: { update_id: 1 } });
    expect(r.statusCode).toBe(200);
  });
});

describe('concurrent license activation (exactly one winner)', () => {
  it('5 simultaneous attempts with the same key: one 200, rest 409', async () => {
    const key = await genLicense();
    const users: string[] = [];
    for (let i = 0; i < 5; i++) { const u = await devLogin(1200 + i, `racer${i}`); users.push(u.token); }
    const results = await Promise.all(users.map((t) => activate(t, key)));
    const codes = results.map((r) => r.statusCode);
    expect(codes.filter((c) => c === 200).length).toBe(1);
    expect(codes.filter((c) => c === 409).length).toBe(4);
  });
  it('same user activating twice is rejected', async () => {
    const r = await activate(aliceToken, await genLicense());
    expect(r.statusCode).toBe(409);
  });
});

describe('private media access', () => {
  it('DM attachment: member 200, licensed outsider 403, anonymous 401', async () => {
    // alice uploads a PNG (multipart inject)
    const boundary = '----p2boundary';
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 1, 2, 3]);
    const body = Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="pic.png"\r\nContent-Type: image/png\r\n\r\n`), png, Buffer.from(`\r\n--${boundary}--\r\n`)]);
    const up = await ctx.app.inject({ method: 'POST', url: '/api/uploads', headers: { ...auth(aliceToken), 'content-type': `multipart/form-data; boundary=${boundary}` }, payload: body });
    expect(up.statusCode).toBe(200); const att = JSON.parse(up.body);
    const conv = JSON.parse((await ctx.app.inject({ method: 'POST', url: '/api/conversations', headers: auth(aliceToken), payload: { userId: bobId } })).body);
    const msg = await ctx.app.inject({ method: 'POST', url: `/api/conversations/${conv.id}/messages`, headers: auth(aliceToken), payload: { body: 'photo', attachmentIds: [att.id] } });
    expect(msg.statusCode).toBe(200);
    const url = att.url as string; expect(url.startsWith('/uploads/')).toBe(true);
    const asBob = await ctx.app.inject({ method: 'GET', url: `${url}?token=${bobToken}` });
    expect(asBob.statusCode).toBe(200);
    const asCarol = await ctx.app.inject({ method: 'GET', url: `${url}?token=${carolToken}` });
    expect(asCarol.statusCode).toBe(403);
    const anon = await ctx.app.inject({ method: 'GET', url });
    expect(anon.statusCode).toBe(401);
  });
});

describe('group membership enforcement + pagination', () => {
  it('removed member loses access; banned user cannot rejoin', async () => {
    const g = JSON.parse((await ctx.app.inject({ method: 'POST', url: '/api/groups', headers: auth(aliceToken), payload: { name: 'P2 Group', isPublic: true } })).body);
    await ctx.app.inject({ method: 'POST', url: `/api/groups/${g.id}/join`, headers: auth(bobToken), payload: {} });
    let r = await ctx.app.inject({ method: 'GET', url: `/api/groups/${g.id}/messages`, headers: auth(bobToken) });
    expect(r.statusCode).toBe(200);
    const kick = await ctx.app.inject({ method: 'POST', url: `/api/groups/${g.id}/members/${bobId}/kick`, headers: auth(aliceToken), payload: {} });
    expect(kick.statusCode).toBe(200);
    r = await ctx.app.inject({ method: 'GET', url: `/api/groups/${g.id}/messages`, headers: auth(bobToken) });
    expect(r.statusCode).toBe(403);
    await ctx.app.inject({ method: 'POST', url: `/api/groups/${g.id}/join`, headers: auth(bobToken), payload: {} });
    await ctx.app.inject({ method: 'POST', url: `/api/groups/${g.id}/members/${bobId}/ban`, headers: auth(aliceToken), payload: {} });
    const rejoin = await ctx.app.inject({ method: 'POST', url: `/api/groups/${g.id}/join`, headers: auth(bobToken), payload: {} });
    expect(rejoin.statusCode).toBe(403);
  });
  it('message pagination: cursor pages do not overlap', async () => {
    const g = JSON.parse((await ctx.app.inject({ method: 'POST', url: '/api/groups', headers: auth(aliceToken), payload: { name: 'P2 Page Group', isPublic: true } })).body);
    for (let i = 0; i < 35; i++) await ctx.app.inject({ method: 'POST', url: `/api/groups/${g.id}/messages`, headers: auth(aliceToken), payload: { body: `m${i}` } });
    const p1 = JSON.parse((await ctx.app.inject({ method: 'GET', url: `/api/groups/${g.id}/messages?limit=30`, headers: auth(aliceToken) })).body);
    expect(p1.items.length).toBe(30); expect(p1.nextCursor).toBeTruthy();
    const p2 = JSON.parse((await ctx.app.inject({ method: 'GET', url: `/api/groups/${g.id}/messages?limit=30&cursor=${encodeURIComponent(p1.nextCursor)}`, headers: auth(aliceToken) })).body);
    expect(p2.items.length).toBe(5);
    const ids1 = new Set(p1.items.map((m: any) => m.id)); expect(p2.items.every((m: any) => !ids1.has(m.id))).toBe(true);
  });
});

describe('socket authorization & revocation', () => {
  it('revoked license disconnects live sockets; unlicensed sockets are refused', async () => {
    const port = await listenPort(ctx);
    const url = `http://127.0.0.1:${port}`;
    // carol (licensed) connects fine
    const sock: Socket = ioClient(url, { auth: { token: carolToken }, transports: ['websocket'] });
    await new Promise<void>((res, rej) => { sock.on('connect', res); sock.on('connect_error', rej); setTimeout(() => rej(new Error('connect timeout')), 5000); });
    // find carol's license and revoke it as admin
    const lics = JSON.parse((await ctx.app.inject({ method: 'GET', url: '/api/admin/licenses', headers: auth(adminToken) })).body);
    const mine = lics.find((l: any) => l.boundUserId === carolId && l.status === 'active');
    expect(mine).toBeTruthy();
    const disconnected = new Promise<void>((res) => sock.on('disconnect', () => res()));
    const rev = await ctx.app.inject({ method: 'POST', url: `/api/admin/licenses/${mine.id}/revoke`, headers: auth(adminToken), payload: {} });
    expect(rev.statusCode).toBe(200);
    await Promise.race([disconnected, new Promise((_, rej) => setTimeout(() => rej(new Error('socket not disconnected after revocation')), 5000))]);
    // API also blocked
    const api = await ctx.app.inject({ method: 'GET', url: '/api/conversations', headers: auth(carolToken) });
    expect(api.statusCode).toBe(403);
    // reconnect attempt refused (connect_error)
    const sock2: Socket = ioClient(url, { auth: { token: carolToken }, transports: ['websocket'], reconnection: false });
    const err = await new Promise<any>((res) => { sock2.on('connect_error', (e) => res(e)); sock2.on('connect', () => res(null)); setTimeout(() => res(new Error('timeout')), 4000); });
    expect(err).toBeTruthy(); expect(err.message || '').toMatch(/License|Unauthorized|Forbidden/i);
    sock.disconnect(); sock2.disconnect();
    void aliceId;
  }, 30000);
});
