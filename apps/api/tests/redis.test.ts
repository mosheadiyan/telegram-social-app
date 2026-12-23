import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { io as ioClient, type Socket } from 'socket.io-client';
import { createApp, type CreatedApp } from '../src/app.js';

// Real Redis required — TEST_REDIS_URL=redis://127.0.0.1:6379
const REDIS_URL = process.env.TEST_REDIS_URL;
const d = REDIS_URL ? describe : describe.skip;

let a1: CreatedApp, a2: CreatedApp, dir: string;
let aliceToken = '', bobToken = '', aliceId = '', bobId = '';
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const listen = (c: CreatedApp) => new Promise<number>((res) => c.app.listen({ port: 0, host: '127.0.0.1' }, () => res((c.app.server.address() as any).port)));

d('Redis: Socket.IO adapter + cross-instance presence/rate-limit', () => {
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tgr-'));
    const dbUrl = `file:${join(dir, 'shared.db')}`;
    const base = { databaseUrl: dbUrl, appEnv: 'development', botToken: '123:t', jwtSecret: 'test-secret-at-least-32-characters-long-xx', redisUrl: REDIS_URL! };
    a1 = await createApp(base);
    a2 = await createApp({ ...base, uploadDir: join(dir, 'up2') });
    const dev = async (id: number, u: string) => JSON.parse((await a1.app.inject({ method: 'POST', url: '/api/auth/dev', payload: { telegramId: id, username: u, firstName: u } })).body);
    const admin = await dev(9501, 'r_admin');
    const { users } = await import('../src/db/schema.js'); const { eq } = await import('drizzle-orm');
    a1.db.update(users).set({ role: 'superadmin' }).where(eq(users.telegramId, 9501)).run();
    const al = await dev(1501, 'r_alice'); aliceToken = al.token; aliceId = al.user.id;
    const bo = await dev(1502, 'r_bob'); bobToken = bo.token; bobId = bo.user.id;
    const gen = async () => JSON.parse((await a1.app.inject({ method: 'POST', url: '/api/admin/licenses', headers: auth(admin.token), payload: { count: 1, lifetime: true } })).body).keys[0];
    await a1.app.inject({ method: 'POST', url: '/api/licenses/activate', headers: auth(aliceToken), payload: { key: await gen() } });
    await a1.app.inject({ method: 'POST', url: '/api/licenses/activate', headers: auth(bobToken), payload: { key: await gen() } });
  });
  afterAll(async () => { await a1.app.close(); await a2.app.close(); a1.io.close(); a2.io.close(); try { rmSync(dir, { recursive: true, force: true }); } catch {} });

  it('message sent via instance 2 socket is received by client on instance 1 (Redis adapter)', async () => {
    const p1 = await listen(a1); const p2 = await listen(a2);
    const conv = JSON.parse((await a1.app.inject({ method: 'POST', url: '/api/conversations', headers: auth(aliceToken), payload: { userId: bobId } })).body);
    const sBob: Socket = ioClient(`http://127.0.0.1:${p1}`, { auth: { token: bobToken }, transports: ['websocket'] });
    await new Promise<void>((res, rej) => { sBob.on('connect', res); sBob.on('connect_error', rej); setTimeout(() => rej(new Error('timeout')), 6000); });
    const received = new Promise<any>((res) => sBob.on('message', (m: any) => { if (m.conversationId === conv.id) res(m); }));
    const sAlice: Socket = ioClient(`http://127.0.0.1:${p2}`, { auth: { token: aliceToken }, transports: ['websocket'] });
    await new Promise<void>((res, rej) => { sAlice.on('connect', res); sAlice.on('connect_error', rej); setTimeout(() => rej(new Error('timeout2')), 6000); });
    const ack: any = await sAlice.timeout(6000).emitWithAck('message:send', { conversationId: conv.id, body: 'cross-instance hello' });
    expect(ack.ok).toBe(true);
    const msg: any = await Promise.race([received, new Promise((_, rej) => setTimeout(() => rej(new Error('no cross-instance message')), 6000))]);
    expect(msg.body).toBe('cross-instance hello');
    sBob.disconnect(); sAlice.disconnect();
  }, 30000);

  it('presence is visible across instances via Redis', async () => {
    const p1 = (a1.app.server.address() as any).port || (await listen(a1));
    const sock: Socket = ioClient(`http://127.0.0.1:${p1}`, { auth: { token: aliceToken }, transports: ['websocket'] });
    await new Promise<void>((res, rej) => { sock.on('connect', res); sock.on('connect_error', rej); setTimeout(() => rej(new Error('timeout')), 6000); });
    // poll instance 2 discover until alice shows online (presence cache refreshes every 3s)
    let online = false;
    for (let i = 0; i < 12 && !online; i++) {
      const r = JSON.parse((await a2.app.inject({ method: 'GET', url: '/api/discover?q=r_alice&type=users', headers: auth(bobToken) })).body);
      online = (r.users || []).some((u: any) => u.id === aliceId && u.isOnline);
      if (!online) await new Promise((r2) => setTimeout(r2, 700));
    }
    expect(online).toBe(true);
    sock.disconnect();
  }, 30000);
});
