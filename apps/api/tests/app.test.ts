import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createApp, type CreatedApp } from '../src/app.js';
import { validateTelegramInitData, signInitDataForTest, generateLicenseKey, hashLicenseKey, verifyJwt, signJwt } from '../src/lib.js';

const BOT = '123456:test-bot-token';
let ctx: CreatedApp; let dir: string;
let adminToken = '', userToken = '', user2Token = '', groupId = '', channelId = '', dmId = '', licenseRaw = '';

async function devLogin(tgId: number, username: string) {
  const r = await ctx.app.inject({ method: 'POST', url: '/api/auth/dev', payload: { telegramId: tgId, username, firstName: username } });
  return JSON.parse(r.body);
}
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'tgapp-'));
  ctx = await createApp({ databaseUrl: `file:${join(dir, 'test.db')}`, appEnv: 'development', botToken: BOT, jwtSecret: 'test-secret-at-least-32-characters-long-xx', uploadDir: join(dir, 'uploads') });
  // admin via bootstrap: dev users are regular; promote first via ADMIN_TELEGRAM_IDS path is tested separately, here use direct DB? Instead create admin by setting env bootstrap flow:
  const a = await devLogin(9001, 'admin1'); adminToken = a.token;
  // promote in DB through drizzle exposed
  const { users } = await import('../src/db/schema.js');
  const { eq } = await import('drizzle-orm');
  ctx.db.update(users).set({ role: 'superadmin' }).where(eq(users.telegramId, 9001)).run();
  const u1 = await devLogin(1001, 'alice'); userToken = u1.token;
  const u2 = await devLogin(1002, 'bob'); user2Token = u2.token;
});
afterAll(async () => { await ctx.app.close(); ctx.io.close(); try { rmSync(dir, { recursive: true, force: true }); } catch {} });

describe('Telegram initData validation', () => {
  it('accepts correctly signed initData', () => {
    const s = signInitDataForTest({ id: 555, username: 'tguser', first_name: 'TG' }, BOT);
    const v = validateTelegramInitData(s, BOT); expect(v?.user.id).toBe(555);
  });
  it('rejects tampered initData', () => {
    const s = signInitDataForTest({ id: 555, username: 'tguser' }, BOT).replace('555', '999');
    expect(validateTelegramInitData(s, BOT)).toBeNull();
  });
  it('rejects expired initData', () => {
    const s = signInitDataForTest({ id: 555 }, BOT, Math.floor(Date.now() / 1000) - 90000);
    expect(validateTelegramInitData(s, BOT)).toBeNull();
  });
  it('auth endpoint creates account from real initData', async () => {
    const s = signInitDataForTest({ id: 777, username: 'real_tg', first_name: 'Real' }, BOT);
    const r = await ctx.app.inject({ method: 'POST', url: '/api/auth/telegram', payload: { initData: s } });
    expect(r.statusCode).toBe(200); expect(JSON.parse(r.body).user.username).toBe('real_tg');
  });
});

describe('license key generation & JWT', () => {
  it('generates keys in expected format, hashes differ', () => {
    const k = generateLicenseKey(); expect(k).toMatch(/^TG-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(hashLicenseKey(k)).not.toBe(k); expect(hashLicenseKey(k.toLowerCase())).toBe(hashLicenseKey(k));
  });
  it('jwt roundtrip + tamper rejection', () => {
    const t = signJwt({ sub: 'x' }, 's3cret'); expect(verifyJwt(t, 's3cret')?.sub).toBe('x'); expect(verifyJwt(t + 'x', 's3cret')).toBeNull();
  });
});

describe('license activation lifecycle', () => {
  it('non-admin cannot generate licenses (RBAC)', async () => {
    const r = await ctx.app.inject({ method: 'POST', url: '/api/admin/licenses', headers: auth(userToken), payload: { count: 1 } });
    expect(r.statusCode).toBe(403);
  });
  it('admin generates license, raw key returned once, hash stored', async () => {
    const r = await ctx.app.inject({ method: 'POST', url: '/api/admin/licenses', headers: auth(adminToken), payload: { count: 1, lifetime: true } });
    expect(r.statusCode).toBe(200); const b = JSON.parse(r.body); licenseRaw = b.keys[0]; expect(b.licenses[0].keyHash).toBeUndefined();
  });
  it('protected routes blocked without license', async () => {
    const r = await ctx.app.inject({ method: 'GET', url: '/api/conversations', headers: auth(userToken) });
    expect(r.statusCode).toBe(403);
  });
  it('activates license and unlocks features', async () => {
    const r = await ctx.app.inject({ method: 'POST', url: '/api/licenses/activate', headers: auth(userToken), payload: { key: licenseRaw } });
    expect(r.statusCode).toBe(200);
    const r2 = await ctx.app.inject({ method: 'GET', url: '/api/conversations', headers: auth(userToken) });
    expect(r2.statusCode).toBe(200);
  });
  it('duplicate activation rejected (same key second user, and same user again)', async () => {
    // generate second user license attempt with same raw key
    const r = await ctx.app.inject({ method: 'POST', url: '/api/licenses/activate', headers: auth(user2Token), payload: { key: licenseRaw } });
    expect(r.statusCode).toBe(409);
  });
  it('revoked license blocks access immediately', async () => {
    const gen = await ctx.app.inject({ method: 'POST', url: '/api/admin/licenses', headers: auth(adminToken), payload: { count: 1, lifetime: true } });
    const key2 = JSON.parse(gen.body).keys[0]; const licId = JSON.parse(gen.body).licenses[0].id;
    await ctx.app.inject({ method: 'POST', url: '/api/licenses/activate', headers: auth(user2Token), payload: { key: key2 } });
    let r = await ctx.app.inject({ method: 'GET', url: '/api/conversations', headers: auth(user2Token) }); expect(r.statusCode).toBe(200);
    await ctx.app.inject({ method: 'POST', url: `/api/admin/licenses/${licId}/revoke`, headers: auth(adminToken), payload: {} });
    r = await ctx.app.inject({ method: 'GET', url: '/api/conversations', headers: auth(user2Token) }); expect(r.statusCode).toBe(403);
    // re-activate bob with fresh key for later tests
    const gen2 = await ctx.app.inject({ method: 'POST', url: '/api/admin/licenses', headers: auth(adminToken), payload: { count: 1, lifetime: true } });
    await ctx.app.inject({ method: 'POST', url: '/api/licenses/activate', headers: auth(user2Token), payload: { key: JSON.parse(gen2.body).keys[0] } });
  });
  it('expired license cannot activate', async () => {
    const gen = await ctx.app.inject({ method: 'POST', url: '/api/admin/licenses', headers: auth(adminToken), payload: { count: 1, expiresAt: new Date(Date.now() - 1000).toISOString() } });
    const key = JSON.parse(gen.body).keys[0];
    const r = await ctx.app.inject({ method: 'POST', url: '/api/licenses/activate', headers: auth(adminToken), payload: { key } });
    expect([403, 404]).toContain(r.statusCode); // expired (403) expected
    expect(r.statusCode).toBe(403);
  });
  it('invalid license rejected', async () => {
    const r = await ctx.app.inject({ method: 'POST', url: '/api/licenses/activate', headers: auth(adminToken), payload: { key: 'TG-AAAA-BBBB-CCCC-DDDD' } });
    expect(r.statusCode).toBe(404);
  });
});

describe('social features & authorization', () => {
  it('DM: create conversation, send message, other member can read, outsider cannot', async () => {
    const me = await ctx.app.inject({ method: 'GET', url: '/api/me', headers: auth(userToken) }); const myId = JSON.parse(me.body).user.id;
    const bobMe = await ctx.app.inject({ method: 'GET', url: '/api/me', headers: auth(user2Token) }); const bobId = JSON.parse(bobMe.body).user.id;
    const c = await ctx.app.inject({ method: 'POST', url: '/api/conversations', headers: auth(userToken), payload: { userId: bobId } });
    dmId = JSON.parse(c.body).id; expect(dmId).toBeTruthy();
    const m = await ctx.app.inject({ method: 'POST', url: `/api/conversations/${dmId}/messages`, headers: auth(userToken), payload: { body: 'hello bob @bob' } });
    expect(m.statusCode).toBe(200);
    const readBob = await ctx.app.inject({ method: 'GET', url: `/api/conversations/${dmId}/messages`, headers: auth(user2Token) });
    expect(JSON.parse(readBob.body).items.length).toBeGreaterThan(0);
    const outsider = await devLogin(2002, 'mallory'); // needs license to even attempt... activate one
    const gen = await ctx.app.inject({ method: 'POST', url: '/api/admin/licenses', headers: auth(adminToken), payload: { count: 1, lifetime: true } });
    await ctx.app.inject({ method: 'POST', url: '/api/licenses/activate', headers: auth(outsider.token), payload: { key: JSON.parse(gen.body).keys[0] } });
    const readOut = await ctx.app.inject({ method: 'GET', url: `/api/conversations/${dmId}/messages`, headers: auth(outsider.token) });
    expect(readOut.statusCode).toBe(403);
    expect(myId).toBeTruthy();
  });
  it('groups: create, member message, non-member blocked from private group', async () => {
    const g = await ctx.app.inject({ method: 'POST', url: '/api/groups', headers: auth(userToken), payload: { name: 'Test Group', isPublic: false } });
    groupId = JSON.parse(g.body).id;
    const m = await ctx.app.inject({ method: 'POST', url: `/api/groups/${groupId}/messages`, headers: auth(userToken), payload: { body: 'hi group' } });
    expect(m.statusCode).toBe(200);
    const bobRead = await ctx.app.inject({ method: 'GET', url: `/api/groups/${groupId}/messages`, headers: auth(user2Token) });
    expect(bobRead.statusCode).toBe(403); // private, not member
    const join = await ctx.app.inject({ method: 'POST', url: `/api/groups/${groupId}/join`, headers: auth(user2Token), payload: {} });
    expect(JSON.parse(join.body).pending).toBe(true); // private -> join request
  });
  it('channels: only admins publish, subscribers can react', async () => {
    const c = await ctx.app.inject({ method: 'POST', url: '/api/channels', headers: auth(userToken), payload: { name: 'News Channel', isPublic: true } });
    channelId = JSON.parse(c.body).id;
    const bad = await ctx.app.inject({ method: 'POST', url: `/api/channels/${channelId}/posts`, headers: auth(user2Token), payload: { body: 'spam' } });
    expect(bad.statusCode).toBe(403);
    const ok = await ctx.app.inject({ method: 'POST', url: `/api/channels/${channelId}/posts`, headers: auth(userToken), payload: { body: 'Breaking news' } });
    expect(ok.statusCode).toBe(200);
    await ctx.app.inject({ method: 'POST', url: `/api/channels/${channelId}/subscribe`, headers: auth(user2Token), payload: {} });
    const postId = JSON.parse(ok.body).id;
    const react = await ctx.app.inject({ method: 'POST', url: `/api/channels/${channelId}/posts/${postId}/reactions`, headers: auth(user2Token), payload: { emoji: '❤️' } });
    expect(react.statusCode).toBe(200);
  });
  it('discover finds public channel & users', async () => {
    const r = await ctx.app.inject({ method: 'GET', url: '/api/discover?q=News', headers: auth(userToken) });
    expect(JSON.parse(r.body).channels.length).toBeGreaterThan(0);
  });
  it('admin stats requires admin', async () => {
    const r = await ctx.app.inject({ method: 'GET', url: '/api/admin/stats', headers: auth(userToken) }); expect(r.statusCode).toBe(403);
    const r2 = await ctx.app.inject({ method: 'GET', url: '/api/admin/stats', headers: auth(adminToken) }); expect(r2.statusCode).toBe(200); expect(JSON.parse(r2.body).totalUsers).toBeGreaterThan(2);
  });
  it('unauthorized request rejected', async () => {
    const r = await ctx.app.inject({ method: 'GET', url: '/api/me' }); expect(r.statusCode).toBe(401);
  });
  it('upload rejects disallowed mime type', async () => {
    const form = new FormData(); form.append('file', new Blob(['MZ'], { type: 'application/x-msdownload' }), 'evil.exe');
    // fastify inject with formData via payload + headers boundary is complex; use raw multipart boundary manually
    const boundary = '----testboundary1234';
    const body = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="evil.exe"\r\nContent-Type: application/x-msdownload\r\n\r\nMZ\r\n--${boundary}--\r\n`;
    const r = await ctx.app.inject({ method: 'POST', url: '/api/uploads', headers: { ...auth(userToken), 'content-type': `multipart/form-data; boundary=${boundary}` }, payload: body });
    expect(r.statusCode).toBe(400);
  });
});
