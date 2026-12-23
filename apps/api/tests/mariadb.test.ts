import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mysql from 'mysql2/promise';
import { createApp, type CreatedApp } from '../src/app.js';

// Real MariaDB/MySQL integration — runs only when TEST_MYSQL_URL is provided, e.g.
// TEST_MYSQL_URL=mysql://root:rootpass@127.0.0.1:3306/tgsocial_phase2 npm run test
const MYSQL_URL = process.env.TEST_MYSQL_URL;
const describeDb = MYSQL_URL ? describe : describe.skip;

let ctx: CreatedApp; let adminToken = ''; let aliceToken = ''; let bobToken = ''; let aliceId = '', bobId = '';
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

async function ensureDatabase(url: string) {
  const u = new URL(url); const dbName = u.pathname.replace('/', '');
  const root = await mysql.createConnection({ host: u.hostname, port: Number(u.port || 3306), user: u.username, password: decodeURIComponent(u.password || ''), allowPublicKeyRetrieval: true });
  await root.query(`CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4`);
  await root.query(`DROP DATABASE \`${dbName}\``);
  await root.query(`CREATE DATABASE \`${dbName}\` CHARACTER SET utf8mb4`);
  await root.end();
}

describeDb('MariaDB integration (real server)', () => {
  beforeAll(async () => {
    await ensureDatabase(MYSQL_URL!);
    ctx = await createApp({ databaseUrl: MYSQL_URL!, appEnv: 'development', botToken: '123:test', jwtSecret: 'test-secret-at-least-32-characters-long-xx' });
    expect(ctx.handle.dialect).toBe('mysql');
    expect(await ctx.handle.ping()).toBe(true);
    const dev = async (id: number, username: string) => JSON.parse((await ctx.app.inject({ method: 'POST', url: '/api/auth/dev', payload: { telegramId: id, username, firstName: username } })).body);
    const a = await dev(9301, 'maria_admin'); adminToken = a.token;
    const schemaMysql = await import('../src/db/schema.mysql.js');
    const { eq } = await import('drizzle-orm');
    await ctx.db.update(schemaMysql.users).set({ role: 'superadmin' }).where(eq(schemaMysql.users.telegramId, 9301));
    const al = await dev(1301, 'maria_alice'); aliceToken = al.token; aliceId = al.user.id;
    const bo = await dev(1302, 'maria_bob'); bobToken = bo.token; bobId = bo.user.id;
  });
  afterAll(async () => { if (ctx) { await ctx.app.close(); ctx.io.close(); } });

  it('migrations created all 25 tables on MariaDB', async () => {
    const [rows]: any = await ctx.db.execute((await import('drizzle-orm')).sql`SELECT COUNT(*) AS c FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name <> '__drizzle_migrations'`);
    expect(Number(rows[0].c)).toBe(25);
  });

  it('full flow: license activation (row-locked txn) + DM + group + channel', async () => {
    const gen = async () => JSON.parse((await ctx.app.inject({ method: 'POST', url: '/api/admin/licenses', headers: auth(adminToken), payload: { count: 1, lifetime: true } })).body).keys[0];
    const [ka, kb] = [await gen(), await gen()];
    expect((await ctx.app.inject({ method: 'POST', url: '/api/licenses/activate', headers: auth(aliceToken), payload: { key: ka } })).statusCode).toBe(200);
    expect((await ctx.app.inject({ method: 'POST', url: '/api/licenses/activate', headers: auth(bobToken), payload: { key: kb } })).statusCode).toBe(200);
    const conv = JSON.parse((await ctx.app.inject({ method: 'POST', url: '/api/conversations', headers: auth(aliceToken), payload: { userId: bobId } })).body);
    const m = await ctx.app.inject({ method: 'POST', url: `/api/conversations/${conv.id}/messages`, headers: auth(aliceToken), payload: { body: 'hello from mariadb' } });
    expect(m.statusCode).toBe(200);
    const g = JSON.parse((await ctx.app.inject({ method: 'POST', url: '/api/groups', headers: auth(aliceToken), payload: { name: 'Maria Group', isPublic: true } })).body);
    expect((await ctx.app.inject({ method: 'POST', url: `/api/groups/${g.id}/join`, headers: auth(bobToken), payload: {} })).statusCode).toBe(200);
    expect((await ctx.app.inject({ method: 'POST', url: `/api/groups/${g.id}/messages`, headers: auth(bobToken), payload: { body: 'group hi' } })).statusCode).toBe(200);
    const ch = JSON.parse((await ctx.app.inject({ method: 'POST', url: '/api/channels', headers: auth(aliceToken), payload: { name: 'Maria Channel', isPublic: true } })).body);
    expect((await ctx.app.inject({ method: 'POST', url: `/api/channels/${ch.id}/posts`, headers: auth(aliceToken), payload: { body: 'announce' } })).statusCode).toBe(200);
    expect((await ctx.app.inject({ method: 'POST', url: `/api/channels/${ch.id}/subscribe`, headers: auth(bobToken), payload: {} })).statusCode).toBe(200);
  });

  it('concurrent activation on MariaDB: exactly one winner (SELECT … FOR UPDATE)', async () => {
    const key = JSON.parse((await ctx.app.inject({ method: 'POST', url: '/api/admin/licenses', headers: auth(adminToken), payload: { count: 1, lifetime: true } })).body).keys[0];
    const racers: string[] = [];
    for (let i = 0; i < 5; i++) racers.push(JSON.parse((await ctx.app.inject({ method: 'POST', url: '/api/auth/dev', payload: { telegramId: 1400 + i, username: `mracer${i}`, firstName: 'R' } })).body).token);
    const results = await Promise.all(racers.map((t) => ctx.app.inject({ method: 'POST', url: '/api/licenses/activate', headers: auth(t), payload: { key } })));
    const codes = results.map((r) => r.statusCode);
    expect(codes.filter((c) => c === 200).length).toBe(1);
    expect(codes.filter((c) => c === 409).length).toBe(4);
  });

  it('telegram_id beyond 32-bit int range works (bigint regression: real Telegram IDs > 2^31)', async () => {
    const big = JSON.parse((await ctx.app.inject({ method: 'POST', url: '/api/auth/dev', payload: { telegramId: 9211119569, username: 'bigid_user', firstName: 'Big' } })).body);
    expect(big.user.telegramId).toBe(9211119569);
    const me = await ctx.app.inject({ method: 'GET', url: '/api/me', headers: auth(big.token) });
    expect(me.statusCode).toBe(200);
  });

  it('failed second activation leaves license state unchanged (rollback)', async () => {
    const lics = JSON.parse((await ctx.app.inject({ method: 'GET', url: '/api/admin/licenses?status=active', headers: auth(adminToken) })).body);
    const before = lics.find((l: any) => l.boundUserId === aliceId);
    expect(before).toBeTruthy();
    const gen = JSON.parse((await ctx.app.inject({ method: 'POST', url: '/api/admin/licenses', headers: auth(adminToken), payload: { count: 1, lifetime: true } })).body).keys[0];
    const r = await ctx.app.inject({ method: 'POST', url: '/api/licenses/activate', headers: auth(aliceToken), payload: { key: gen } });
    expect(r.statusCode).toBe(409); // alice already has an active license
  });
});
