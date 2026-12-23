import Fastify from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { Server } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { eq, and, desc, lt, gt, or, like, ne, isNull, inArray, sql, count } from 'drizzle-orm';
import { z } from 'zod';
import { randomBytes, randomUUID, createHash, createHmac } from 'node:crypto';
import { mkdirSync, writeFileSync, existsSync, createReadStream } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, createDb, validateEnv, type AppConfig, type DbHandle } from './config.js';
import { validateTelegramInitData, signJwt, verifyJwt, sha256, generateLicenseKey, hashLicenseKey, licensePrefix, isLicenseActiveAt } from './lib.js';
import { createRedisClient, RateLimiter, PresenceStore } from './store.js';

type AnyRow = any;

/** Atomic license activation. MySQL/MariaDB: SELECT ... FOR UPDATE inside a real
 *  transaction (concurrent attempts serialize on the row lock). SQLite:
 *  synchronous better-sqlite3 transaction. Exactly one caller can win. */
export async function activateLicenseTx(handle: DbHandle, rawKey: string, userId: string): Promise<AnyRow> {
  const S = handle.schema; const db = handle.db; const hash = hashLicenseKey(rawKey);
  const fail = (msg: string, status: number) => Object.assign(new Error(msg), { status });
  const checkStates = (lic: any) => {
    if (!lic) throw fail('License key not found', 404);
    if (lic.status === 'revoked') throw fail('License has been revoked', 403);
    if (lic.status === 'active') throw fail('License already activated', 409);
    if (lic.status === 'expired' || (lic.expiresAt && new Date(lic.expiresAt) < new Date())) throw fail('License has expired', 403);
  };
  if (handle.dialect === 'mysql') {
    return db.transaction(async (tx: any) => {
      const rows = await tx.select().from(S.licenses).where(eq(S.licenses.keyHash, hash)).for('update');
      const lic = rows[0]; checkStates(lic);
      if (lic.status === 'expired' || (lic.expiresAt && new Date(lic.expiresAt) < new Date())) { await tx.update(S.licenses).set({ status: 'expired' }).where(eq(S.licenses.id, lic.id)); throw fail('License has expired', 403); }
      const existing = await tx.select().from(S.licenses).where(and(eq(S.licenses.boundUserId, userId), eq(S.licenses.status, 'active')));
      if (existing.length) throw fail('Account already has an active license', 409);
      await tx.update(S.licenses).set({ status: 'active', boundUserId: userId, activatedAt: new Date() }).where(eq(S.licenses.id, lic.id));
      await tx.insert(S.licenseActivations).values({ id: randomUUID(), licenseId: lic.id, userId });
      const after = await tx.select().from(S.licenses).where(eq(S.licenses.id, lic.id));
      return after[0];
    });
  }
  return db.transaction((tx: any) => {
    const lic = tx.select().from(S.licenses).where(eq(S.licenses.keyHash, hash)).get();
    checkStates(lic);
    if (lic.status !== 'expired' && lic.expiresAt && new Date(lic.expiresAt) < new Date()) { tx.update(S.licenses).set({ status: 'expired' }).where(eq(S.licenses.id, lic.id)).run(); throw fail('License has expired', 403); }
    const existing = tx.select().from(S.licenses).where(and(eq(S.licenses.boundUserId, userId), eq(S.licenses.status, 'active'))).get();
    if (existing) throw fail('Account already has an active license', 409);
    tx.update(S.licenses).set({ status: 'active', boundUserId: userId, activatedAt: new Date() }).where(eq(S.licenses.id, lic.id)).run();
    tx.insert(S.licenseActivations).values({ licenseId: lic.id, userId }).run();
    return tx.select().from(S.licenses).where(eq(S.licenses.id, lic.id)).get();
  });
}

function s3SignParts(cfg: AppConfig, method: string, urlStr: string, payloadHash: string, contentType?: string) {
  const u = new URL(urlStr); const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '').slice(0, 15) + 'Z';
  const dateStamp = amzDate.slice(0, 8); const region = 'us-east-1'; const service = 's3';
  const scope = `${dateStamp}/${region}/${service}/aws4_request`;
  const hmac = (k: Buffer | string, m: string) => createHmac('sha256', k).update(m).digest();
  const sign = (stringToSign: string) => { let s: any = hmac('AWS4' + cfg.storageSecretKey, dateStamp); s = hmac(s, region); s = hmac(s, service); s = hmac(s, 'aws4_request'); return createHmac('sha256', s).update(stringToSign).digest('hex'); };
  return { u, amzDate, dateStamp, scope, sign, region };
}
async function s3Put(cfg: AppConfig, key: string, buf: Buffer, contentType: string): Promise<string | null> {
  if (!cfg.storageEndpoint || !cfg.storageBucket || !cfg.storageAccessKey || !cfg.storageSecretKey) return null;
  try {
    const url = `${cfg.storageEndpoint.replace(/\/$/, '')}/${cfg.storageBucket}/${key}`;
    const payloadHash = createHash('sha256').update(buf).digest('hex');
    const { u, amzDate, scope, sign } = s3SignParts(cfg, 'PUT', url, payloadHash, contentType);
    const canonicalHeaders = `content-type:${contentType}\nhost:${u.host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
    const signedHeaders = 'content-type;host;x-amz-content-sha256;x-amz-date';
    const canonicalRequest = ['PUT', u.pathname, '', canonicalHeaders, signedHeaders, payloadHash].join('\n');
    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, createHash('sha256').update(canonicalRequest).digest('hex')].join('\n');
    const auth = `AWS4-HMAC-SHA256 Credential=${cfg.storageAccessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${sign(stringToSign)}`;
    const res = await fetch(url, { method: 'PUT', headers: { Authorization: auth, 'Content-Type': contentType, 'x-amz-date': amzDate, 'x-amz-content-sha256': payloadHash }, body: new Uint8Array(buf) });
    if (!res.ok) return null;
    return cfg.storagePublicUrl ? `${cfg.storagePublicUrl.replace(/\/$/, '')}/${key}` : url;
  } catch { return null; }
}
/** Presigned (query-authed, 1h) GET URL for an S3 object — media is not publicly linkable. */
function s3PresignedGet(cfg: AppConfig, urlStr: string): string {
  if (!cfg.storageEndpoint || !cfg.storageSecretKey) return urlStr;
  try {
    const { u, amzDate, dateStamp, scope, sign } = s3SignParts(cfg, 'GET', urlStr, 'UNSIGNED-PAYLOAD');
    const params = new URLSearchParams({ 'X-Amz-Algorithm': 'AWS4-HMAC-SHA256', 'X-Amz-Credential': `${cfg.storageAccessKey}/${scope}`, 'X-Amz-Date': amzDate, 'X-Amz-Expires': '3600', 'X-Amz-SignedHeaders': 'host' });
    const canonicalQuery = [...params.entries()].sort().map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
    const canonicalRequest = ['GET', u.pathname, canonicalQuery, `host:${u.host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n');
    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, createHash('sha256').update(canonicalRequest).digest('hex')].join('\n');
    params.set('X-Amz-Signature', sign(stringToSign));
    return `${u.origin}${u.pathname}?${params.toString()}`;
  } catch { return urlStr; }
}

export async function createApp(overrides: Partial<AppConfig> = {}) {
  const cfg = loadConfig(overrides);
  const envIssues = validateEnv(cfg); // throws in production on insecure config
  const handle = await createDb(cfg);
  const db = handle.db; const S = handle.schema;
  mkdirSync(cfg.uploadDir, { recursive: true });
  const app = Fastify({ logger: cfg.appEnv !== 'test' });
  if (envIssues.length) app.log.warn({ envIssues }, 'environment warnings');
  await app.register(helmet, { contentSecurityPolicy: { directives: { defaultSrc: ["'none'"] } }, crossOriginResourcePolicy: { policy: 'cross-origin' } });
  await app.register(cors, { origin: cfg.webOrigin === '*' ? true : [cfg.webOrigin, 'http://localhost:5173'], credentials: true });
  await app.register(multipart, { limits: { fileSize: cfg.maxUploadMb * 1024 * 1024, files: 1 } });
  const io = new Server(app.server, { cors: { origin: cfg.webOrigin === '*' ? true : cfg.webOrigin } });

  // Redis (optional): adapter + shared presence/rate-limit/typing
  const redis = cfg.redisUrl ? createRedisClient(cfg.redisUrl) : null;
  if (redis) {
    try {
      const pub = createRedisClient(cfg.redisUrl)!; const sub = createRedisClient(cfg.redisUrl)!;
      const withTimeout = (p: Promise<any>, ms = 2500) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('redis connect timeout')), ms))]);
      await withTimeout(Promise.all([(pub as any).connect(), (sub as any).connect()]));
      await withTimeout(pub.ping());
      io.adapter(createAdapter(pub as any, sub as any));
      app.log.info('Socket.IO Redis adapter enabled');
    } catch (e: any) { app.log.warn(`Redis adapter unavailable, single-instance fallback: ${e.message}`); }
  }
  const presence = new PresenceStore(redis);
  const limiter = new RateLimiter(redis);
  const rateOk = async (key: string, limit: number, windowSec = 60) => limiter.check(key, limit, windowSec);

  app.addHook('onClose', async () => { presence.dispose(); try { redis?.disconnect(); } catch {} await handle.close().catch(() => {}); });

  const first = async (q: any) => (await q)[0];
  const getUser = async (id: string) => first(db.select().from(S.users).where(eq(S.users.id, id)));
  const profileOf = async (userId: string) => first(db.select().from(S.userProfiles).where(eq(S.userProfiles.userId, userId)));
  async function insertGet(table: any, values: AnyRow): Promise<AnyRow> {
    const id = randomUUID();
    await db.insert(table).values({ id, ...values });
    return first(db.select().from(table).where(eq(table.id, id)));
  }
  async function safeInsert(table: any, values: AnyRow) { try { await db.insert(table).values({ id: randomUUID(), ...values }); } catch {} }
  async function audit(actorId: string | null, action: string, target?: string, details?: string) { try { await db.insert(S.auditLogs).values({ id: randomUUID(), actorId, action, target, details }); } catch {} }
  async function countOf(table: any, cond?: any): Promise<number> { const rows = await db.select({ c: count() }).from(table).where(cond); return Number(rows[0]?.c || 0); }

  const licenseFor = async (userId: string) => first(db.select().from(S.licenses).where(and(eq(S.licenses.boundUserId, userId), eq(S.licenses.status, 'active'))));
  const hasActiveLicense = async (userId: string) => {
    const lic = await licenseFor(userId); if (!lic) return false;
    if (!isLicenseActiveAt(lic.status, lic.expiresAt)) { await db.update(S.licenses).set({ status: 'expired' }).where(eq(S.licenses.id, lic.id)); return false; }
    return true;
  };
  async function publicUser(u: AnyRow) {
    if (!u) return null;
    const p = await profileOf(u.id); const isOnline = presence.isOnline(u.id);
    return { id: u.id, telegramId: u.telegramId, username: u.username, firstName: u.firstName, lastName: u.lastName, photoUrl: u.photoUrl, role: u.role, suspended: !!u.suspended, language: u.language, onlinePrivacy: u.onlinePrivacy, lastSeenPrivacy: u.lastSeenPrivacy, displayName: p?.displayName || [u.firstName, u.lastName].filter(Boolean).join(' ') || u.username || 'User', bio: p?.bio || '', isOnline: u.onlinePrivacy === 'everyone' ? isOnline : false, lastSeenAt: u.lastSeenPrivacy === 'nobody' ? null : u.lastSeenAt };
  }
  // Bounded concurrency for Bot API calls: group fan-out must not exhaust sockets
  // when Telegram is slow/unreachable (measured in Phase 3 load tests). Excess is dropped.
  let tgInflight = 0; const tgQueue: Array<() => void> = [];
  async function telegramNotify(telegramId: number, text: string) {
    if (!cfg.botToken) return;
    if (tgInflight >= 5) { if (tgQueue.length > 100) return; await new Promise<void>((r) => tgQueue.push(r)); }
    tgInflight++;
    try { await fetch(`https://api.telegram.org/bot${cfg.botToken}/sendMessage`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: telegramId, text }) }); } catch {}
    finally { tgInflight--; tgQueue.shift()?.(); }
  }
  let currentActor = '';
  async function notify(userId: string, type: string, title: string, body?: string, refType?: string, refId?: string) {
    if (userId === currentActor) return;
    await db.insert(S.notifications).values({ id: randomUUID(), userId, type, title, body, refType, refId });
    io.to(`user:${userId}`).emit('notification', { type, title, body, refType, refId });
    const u = await getUser(userId); if (u) void telegramNotify(u.telegramId, `${title}${body ? `\n${body}` : ''}`);
  }
  /** Batched fan-out for group/channel notifications: one multi-row insert + one user lookup
   *  for the whole member set (per-member notify() was measured as a bottleneck at 250 users). */
  async function notifyMany(userIds: string[], type: string, title: string, body?: string, refType?: string, refId?: string) {
    const targets = [...new Set(userIds)].filter((id) => id !== currentActor);
    if (!targets.length) return;
    await db.insert(S.notifications).values(targets.map((userId) => ({ id: randomUUID(), userId, type, title, body, refType, refId })));
    let emitter = io.to(`user:${targets[0]}`); for (const id of targets.slice(1)) emitter = emitter.to(`user:${id}`);
    emitter.emit('notification', { type, title, body, refType, refId });
    if (cfg.botToken) {
      const rows = await db.select({ telegramId: S.users.telegramId }).from(S.users).where(inArray(S.users.id, targets));
      for (const r of rows) void telegramNotify(r.telegramId, `${title}${body ? `\n${body}` : ''}`);
    }
  }
  /** Immediately disconnect a user's sockets (license revoked / suspended / banned / kicked). */
  async function disconnectUserSockets(userId: string) {
    try { const sockets = await io.fetchSockets(); for (const s of sockets) { if ((s.data as any).user?.id === userId) s.disconnect(true); } } catch {}
  }
  async function issueSession(u: AnyRow) {
    const token = signJwt({ sub: u.id, telegramId: u.telegramId, role: u.role }, cfg.jwtSecret);
    try { await db.insert(S.userSessions).values({ id: randomUUID(), userId: u.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 7 * 864e5) }); }
    catch { /* identical token already has a session row — auth still valid */ }
    return token;
  }
  async function upsertTelegramUser(tg: { id: number; username?: string; first_name?: string; last_name?: string; photo_url?: string }) {
    let u = await first(db.select().from(S.users).where(eq(S.users.telegramId, tg.id)));
    const isAdminBootstrap = cfg.adminTelegramIds.includes(String(tg.id));
    if (!u) {
      const base = { telegramId: tg.id, firstName: tg.first_name || null, lastName: tg.last_name || null, photoUrl: tg.photo_url || null, role: isAdminBootstrap ? 'superadmin' : 'user' };
      try { u = await insertGet(S.users, { ...base, username: tg.username || null }); }
      catch { u = await insertGet(S.users, { ...base, username: null }); } // username taken by another account — never 500 on login
      await safeInsert(S.userProfiles, { userId: u.id, displayName: [tg.first_name, tg.last_name].filter(Boolean).join(' ') || tg.username || 'User' });
    } else {
      try { await db.update(S.users).set({ username: tg.username || u.username, firstName: tg.first_name || u.firstName, lastName: tg.last_name || u.lastName, photoUrl: tg.photo_url || u.photoUrl, lastSeenAt: new Date(), ...(isAdminBootstrap ? { role: 'superadmin' } : {}) }).where(eq(S.users.id, u.id)); }
      catch { await db.update(S.users).set({ firstName: tg.first_name || u.firstName, lastName: tg.last_name || u.lastName, photoUrl: tg.photo_url || u.photoUrl, lastSeenAt: new Date(), ...(isAdminBootstrap ? { role: 'superadmin' } : {}) }).where(eq(S.users.id, u.id)); }
      u = await getUser(u.id);
    }
    return u;
  }
  // seed roles/config (inserts are idempotent via existence check)
  try {
    for (const name of ['superadmin', 'admin', 'moderator']) { if (!(await first(db.select().from(S.adminRoles).where(eq(S.adminRoles.name, name))))) await safeInsert(S.adminRoles, { name }); }
    for (const [k, v] of [['default_max_group_members', '200'], ['max_upload_mb', String(cfg.maxUploadMb)], ['app_name', 'Telegram Social']] as const) {
      if (!(await first(db.select().from(S.systemConfig).where(eq(S.systemConfig.key, k))))) { try { await db.insert(S.systemConfig).values({ key: k, value: v, updatedAt: new Date() }); } catch {} }
    }
  } catch {}

  async function authenticate(req: any) {
    const h = String(req.headers.authorization || ((req.query as any)?.token ? `Bearer ${(req.query as any).token}` : ''));
    const token = h.startsWith('Bearer ') ? h.slice(7) : '';
    const payload = token ? verifyJwt(token, cfg.jwtSecret) : null;
    if (!payload?.sub) throw Object.assign(new Error('Unauthorized'), { status: 401 });
    const sess = await first(db.select().from(S.userSessions).where(eq(S.userSessions.tokenHash, sha256(token))));
    if (!sess || new Date(sess.expiresAt) < new Date()) throw Object.assign(new Error('Session expired'), { status: 401 });
    const u = await getUser(String(payload.sub)); if (!u) throw Object.assign(new Error('User not found'), { status: 401 });
    if (u.suspended) throw Object.assign(new Error('Account suspended'), { status: 403 });
    req.user = u; currentActor = u.id; return u;
  }
  const requireLicensed = async (req: any) => { const u = req.user || (await authenticate(req)); if (!(await hasActiveLicense(u.id))) throw Object.assign(new Error('Active license required. Please activate your license key.'), { status: 403, code: 'LICENSE_REQUIRED' }); return u; };
  const requireAdmin = async (req: any) => { const u = req.user || (await authenticate(req)); if (!['admin', 'superadmin'].includes(u.role)) throw Object.assign(new Error('Admin required'), { status: 403 }); return u; };
  const requireModerator = async (req: any) => { const u = req.user || (await authenticate(req)); if (!['admin', 'superadmin', 'moderator'].includes(u.role)) throw Object.assign(new Error('Moderator required'), { status: 403 }); return u; };

  function mediaUrl(att: AnyRow) {
    if (cfg.storageEndpoint && att.url && att.url.startsWith(cfg.storageEndpoint.replace(/\/$/, ''))) return s3PresignedGet(cfg, att.url);
    return att.url;
  }
  async function serializeMessage(m: AnyRow) {
    const atts = (await db.select().from(S.messageAttachments).where(eq(S.messageAttachments.messageId, m.id))).map((a: AnyRow) => ({ ...a, url: mediaUrl(a) }));
    const reacts = await db.select().from(S.messageReactions).where(eq(S.messageReactions.messageId, m.id));
    let reply: any = null;
    if (m.replyToId) { const r = await first(db.select().from(S.messages).where(eq(S.messages.id, m.replyToId))); if (r) reply = { id: r.id, body: r.body, senderId: r.senderId }; }
    const sender = m.senderId ? await getUser(m.senderId) : null;
    return { ...m, deleted: !!m.deletedAt, body: m.deletedAt ? '' : m.body, attachments: atts, reactions: reacts.map((r: AnyRow) => r.emoji), replyTo: reply, sender: sender ? await publicUser(sender) : null };
  }
  async function serializePost(p: AnyRow) {
    const atts = (await db.select().from(S.messageAttachments).where(eq(S.messageAttachments.postId, p.id))).map((a: AnyRow) => ({ ...a, url: mediaUrl(a) }));
    const reacts = await db.select().from(S.messageReactions).where(eq(S.messageReactions.postId, p.id));
    return { ...p, attachments: atts, reactions: reacts.map((r: AnyRow) => r.emoji), author: await publicUser(await getUser(p.authorId)) };
  }
  const groupMember = async (gid: string, uid: string) => first(db.select().from(S.groupMembers).where(and(eq(S.groupMembers.groupId, gid), eq(S.groupMembers.userId, uid))));
  const channelMember = async (cid: string, uid: string) => first(db.select().from(S.channelMembers).where(and(eq(S.channelMembers.channelId, cid), eq(S.channelMembers.userId, uid))));
  const convMember = async (cid: string, uid: string) => first(db.select().from(S.conversationMembers).where(and(eq(S.conversationMembers.conversationId, cid), eq(S.conversationMembers.userId, uid))));
  async function assertGroupAccess(gid: string, uid: string, allowPublicBrowse = false) {
    const g = await first(db.select().from(S.groups).where(eq(S.groups.id, gid))); if (!g) throw Object.assign(new Error('Group not found'), { status: 404 });
    const m = await groupMember(gid, uid);
    if (m?.banned) throw Object.assign(new Error('You are banned from this group'), { status: 403 });
    if (!m && !(allowPublicBrowse && g.isPublic)) throw Object.assign(new Error('Group access denied'), { status: 403 });
    return { g, m };
  }
  async function assertChannelAccess(cid: string, uid: string, allowPublicBrowse = false) {
    const c = await first(db.select().from(S.channels).where(eq(S.channels.id, cid))); if (!c) throw Object.assign(new Error('Channel not found'), { status: 404 });
    const m = await channelMember(cid, uid);
    if (!m && !(allowPublicBrowse && c.isPublic)) throw Object.assign(new Error('Channel access denied'), { status: 403 });
    return { c, m };
  }
  async function linkAttachments(attachmentIds: string[] | undefined, senderId: string, kind: 'message' | 'post', targetId: string) {
    if (!attachmentIds?.length) return;
    for (const aid of attachmentIds) {
      const att = await first(db.select().from(S.messageAttachments).where(and(eq(S.messageAttachments.id, aid), eq(S.messageAttachments.userId, senderId))));
      if (att) await db.update(S.messageAttachments).set(kind === 'message' ? { messageId: targetId } : { postId: targetId }).where(eq(S.messageAttachments.id, aid));
    }
  }
  async function checkMentions(body: string, memberIds: string[], senderId: string, refType: string, refId: string) {
    const mentions = [...body.matchAll(/@([A-Za-z0-9_]{3,})/g)].map((m) => m[1].toLowerCase());
    if (!mentions.length) return;
    for (const uid of memberIds) { if (uid === senderId) continue; const u = await getUser(uid); if (u?.username && mentions.includes(u.username.toLowerCase())) { currentActor = senderId; void notify(uid, 'mention', 'You were mentioned', body.slice(0, 120), refType, refId); } }
  }
  async function createDmMessage(convId: string, sender: AnyRow, body: string, replyToId?: string, attachmentIds?: string[]) {
    const members = await db.select().from(S.conversationMembers).where(eq(S.conversationMembers.conversationId, convId));
    if (!members.some((m: AnyRow) => m.userId === sender.id)) throw Object.assign(new Error('Not a member'), { status: 403 });
    const other = members.find((m: AnyRow) => m.userId !== sender.id);
    if (other) {
      const blk = await first(db.select().from(S.blockedUsers).where(and(eq(S.blockedUsers.blockerId, other.userId), eq(S.blockedUsers.blockedId, sender.id))));
      if (blk) throw Object.assign(new Error('You are blocked by this user'), { status: 403 });
    }
    let msg: AnyRow;
    if (handle.dialect === 'mysql') {
      msg = await db.transaction(async (tx: any) => {
        const id = randomUUID();
        await tx.insert(S.messages).values({ id, conversationId: convId, senderId: sender.id, body, replyToId: replyToId || null });
        if (attachmentIds?.length) for (const aid of attachmentIds) await tx.update(S.messageAttachments).set({ messageId: id }).where(and(eq(S.messageAttachments.id, aid), eq(S.messageAttachments.userId, sender.id)));
        return (await tx.select().from(S.messages).where(eq(S.messages.id, id)))[0];
      });
    } else {
      msg = await insertGet(S.messages, { conversationId: convId, senderId: sender.id, body, replyToId: replyToId || null });
      await linkAttachments(attachmentIds, sender.id, 'message', msg.id);
    }
    currentActor = sender.id; if (other) void notify(other.userId, 'dm', 'New message', body.slice(0, 120), 'conversation', convId);
    void checkMentions(body, members.map((m: AnyRow) => m.userId), sender.id, 'conversation', convId);
    const out = await serializeMessage(msg); io.to(`conv:${convId}`).emit('message', out); return out;
  }
  async function createGroupMessage(gid: string, sender: AnyRow, body: string, replyToId?: string, attachmentIds?: string[]) {
    const { g, m } = await assertGroupAccess(gid, sender.id);
    if (m!.mutedUntil && new Date(m!.mutedUntil) > new Date()) throw Object.assign(new Error('You are muted in this group'), { status: 403 });
    let msg: AnyRow;
    if (handle.dialect === 'mysql') {
      msg = await db.transaction(async (tx: any) => {
        const id = randomUUID();
        await tx.insert(S.messages).values({ id, groupId: gid, senderId: sender.id, body, replyToId: replyToId || null });
        if (attachmentIds?.length) for (const aid of attachmentIds) await tx.update(S.messageAttachments).set({ messageId: id }).where(and(eq(S.messageAttachments.id, aid), eq(S.messageAttachments.userId, sender.id)));
        return (await tx.select().from(S.messages).where(eq(S.messages.id, id)))[0];
      });
    } else {
      msg = await insertGet(S.messages, { groupId: gid, senderId: sender.id, body, replyToId: replyToId || null });
      await linkAttachments(attachmentIds, sender.id, 'message', msg.id);
    }
    const members = (await db.select().from(S.groupMembers).where(and(eq(S.groupMembers.groupId, gid), eq(S.groupMembers.banned, 0))));
    currentActor = sender.id;
    void notifyMany(members.filter((mem: AnyRow) => mem.userId !== sender.id && !mem.notifMuted).map((mem: AnyRow) => mem.userId), 'group_message', `New message in ${g.name}`, body.slice(0, 120), 'group', gid);
    void checkMentions(body, members.map((x: AnyRow) => x.userId), sender.id, 'group', gid);
    const out = await serializeMessage(msg); io.to(`group:${gid}`).emit('message', out); return out;
  }

  // ---------- health ----------
  app.get('/api/health', async () => ({ ok: true, env: cfg.appEnv, dialect: handle.dialect, time: new Date().toISOString() }));
  app.get('/api/ready', async (req, reply) => {
    const dbOk = await handle.ping();
    let redisOk = true; if (redis) { try { redisOk = (await redis.ping()) === 'PONG'; } catch { redisOk = false; } }
    const ok = dbOk && redisOk;
    return reply.code(ok ? 200 : 503).send({ ok, db: dbOk, redis: cfg.redisUrl ? redisOk : 'not-configured', dialect: handle.dialect });
  });

  // ---------- auth ----------
  app.post('/api/auth/telegram', async (req, reply) => {
    if (!(await rateOk(`tg:${req.ip}`, 20))) return reply.code(429).send({ error: 'Too many attempts' });
    const body = z.object({ initData: z.string().min(1) }).parse(req.body);
    if (!cfg.botToken) return reply.code(503).send({ error: 'BOT_TOKEN is not configured on the server. Set it in .env (BotFather token).' });
    const valid = validateTelegramInitData(body.initData, cfg.botToken);
    if (!valid) return reply.code(401).send({ error: 'Invalid Telegram initData signature' });
    const u = await upsertTelegramUser(valid.user); if (u.suspended) return reply.code(403).send({ error: 'Account suspended' });
    const token = await issueSession(u);
    return { token, user: await publicUser(u), licensed: await hasActiveLicense(u.id) };
  });
  app.post('/api/auth/dev', async (req, reply) => {
    if (cfg.appEnv !== 'development') return reply.code(403).send({ error: 'Dev auth disabled outside development' });
    const b = z.object({ telegramId: z.number().optional(), username: z.string().optional(), firstName: z.string().optional() }).parse(req.body || {});
    const u = await upsertTelegramUser({ id: b.telegramId || 1000001, username: b.username || 'dev_user', first_name: b.firstName || 'Dev', last_name: 'User' });
    return { token: await issueSession(u), user: await publicUser(u), licensed: await hasActiveLicense(u.id), dev: true };
  });
  app.post('/api/admin/bootstrap', { preHandler: authenticate }, async (req: any, reply) => {
    const b = z.object({ secret: z.string() }).parse(req.body);
    if (!cfg.adminBootstrapSecret || b.secret !== cfg.adminBootstrapSecret) return reply.code(403).send({ error: 'Invalid bootstrap secret' });
    await db.update(S.users).set({ role: 'superadmin' }).where(eq(S.users.id, req.user.id)); await audit(req.user.id, 'admin.bootstrap', req.user.id);
    return { ok: true, user: await publicUser(await getUser(req.user.id)) };
  });
  app.get('/api/me', { preHandler: authenticate }, async (req: any) => ({ user: await publicUser(req.user), licensed: await hasActiveLicense(req.user.id), license: (await licenseFor(req.user.id)) || null }));
  app.patch('/api/me/profile', { preHandler: authenticate }, async (req: any) => {
    const b = z.object({ displayName: z.string().max(80).optional(), bio: z.string().max(500).optional(), username: z.string().regex(/^[A-Za-z0-9_]{3,32}$/).optional(), photoUrl: z.string().max(1000).optional(), language: z.enum(['en', 'my']).optional(), onlinePrivacy: z.enum(['everyone', 'nobody']).optional(), lastSeenPrivacy: z.enum(['everyone', 'nobody']).optional() }).parse(req.body);
    if (b.username && b.username.toLowerCase() !== (req.user.username || '').toLowerCase()) {
      const ex = await first(db.select().from(S.users).where(eq(S.users.username, b.username))); if (ex && ex.id !== req.user.id) return { error: 'Username taken' };
    }
    const setU: AnyRow = {}; if (b.username !== undefined) setU.username = b.username; if (b.photoUrl !== undefined) setU.photoUrl = b.photoUrl; if (b.language !== undefined) setU.language = b.language; if (b.onlinePrivacy !== undefined) setU.onlinePrivacy = b.onlinePrivacy; if (b.lastSeenPrivacy !== undefined) setU.lastSeenPrivacy = b.lastSeenPrivacy; setU.updatedAt = new Date();
    await db.update(S.users).set(setU).where(eq(S.users.id, req.user.id));
    const p = await profileOf(req.user.id);
    if (p) { const setP: AnyRow = { updatedAt: new Date() }; if (b.displayName !== undefined) setP.displayName = b.displayName; if (b.bio !== undefined) setP.bio = b.bio; await db.update(S.userProfiles).set(setP).where(eq(S.userProfiles.userId, req.user.id)); }
    else await safeInsert(S.userProfiles, { userId: req.user.id, displayName: b.displayName, bio: b.bio });
    return { user: await publicUser(await getUser(req.user.id)) };
  });
  app.post('/api/licenses/activate', { preHandler: authenticate }, async (req: any, reply) => {
    if (!(await rateOk(`lic:${req.ip}:${req.user.id}`, 10))) return reply.code(429).send({ error: 'Too many license attempts. Try again later.' });
    const b = z.object({ key: z.string().min(8).max(64) }).parse(req.body);
    try { const lic = await activateLicenseTx(handle, b.key, req.user.id); await audit(req.user.id, 'license.activate', lic.id); return { ok: true, license: lic }; }
    catch (e: any) { return reply.code(e.status || 400).send({ error: e.message }); }
  });
  app.get('/api/me/blocked', { preHandler: authenticate }, async (req: any) => {
    const rows = await db.select().from(S.blockedUsers).where(eq(S.blockedUsers.blockerId, req.user.id));
    return Promise.all(rows.map(async (b: AnyRow) => publicUser(await getUser(b.blockedId))));
  });
  app.post('/api/users/:id/block', { preHandler: requireLicensed }, async (req: any, reply) => {
    const target = await getUser(req.params.id); if (!target) return reply.code(404).send({ error: 'User not found' });
    if (target.id === req.user.id) return reply.code(400).send({ error: 'Cannot block yourself' });
    await safeInsert(S.blockedUsers, { blockerId: req.user.id, blockedId: target.id }); return { ok: true };
  });
  app.delete('/api/users/:id/block', { preHandler: requireLicensed }, async (req: any) => { await db.delete(S.blockedUsers).where(and(eq(S.blockedUsers.blockerId, req.user.id), eq(S.blockedUsers.blockedId, req.params.id))); return { ok: true }; });
  app.post('/api/reports', { preHandler: requireLicensed }, async (req: any) => {
    const b = z.object({ targetType: z.enum(['user', 'group', 'channel', 'message']), targetId: z.string(), reason: z.string().max(500).optional() }).parse(req.body);
    const r = await insertGet(S.moderationReports, { reporterId: req.user.id, targetType: b.targetType, targetId: b.targetId, reason: b.reason }); await audit(req.user.id, 'report.create', r.id); return r;
  });

  // ---------- uploads (private media) ----------
  app.post('/api/uploads', { preHandler: requireLicensed }, async (req: any, reply) => {
    if (!(await rateOk(`upload:${req.user.id}`, 30))) return reply.code(429).send({ error: 'Upload rate limit exceeded. Try again later.' });
    const file = await req.file(); if (!file) return reply.code(400).send({ error: 'No file' });
    const buf = await file.toBuffer();
    const allowed = /^(image|video|audio)\//.test(file.mimetype) || file.mimetype === 'application/pdf';
    if (!allowed) return reply.code(400).send({ error: 'File type not allowed. Images, videos, voice/audio only.' });
    if (buf.length > cfg.maxUploadMb * 1024 * 1024) return reply.code(400).send({ error: 'File too large' });
    const ext = (file.filename.split('.').pop() || 'bin').replace(/[^A-Za-z0-9]/g, '').slice(0, 8);
    const name = `${Date.now()}-${randomBytes(8).toString('hex')}.${ext}`; const key = `uploads/${name}`;
    let url = await s3Put(cfg, key, buf, file.mimetype);
    if (!url) { writeFileSync(join(cfg.uploadDir, name), buf); url = `/uploads/${name}`; }
    const kind = file.mimetype.startsWith('image') ? 'photo' : file.mimetype.startsWith('video') ? 'video' : file.mimetype.startsWith('audio') ? 'voice' : 'file';
    return insertGet(S.messageAttachments, { userId: req.user.id, url, mime: file.mimetype, size: buf.length, kind, fileName: file.filename });
  });
  app.get('/uploads/:file', async (req: any, reply) => {
    // Private media: require a valid licensed session (Bearer header or ?token= for <img>/<audio> tags)
    // and membership of the conversation/group/channel the attachment belongs to (or ownership).
    let user: AnyRow;
    try { user = await authenticate(req); if (!(await hasActiveLicense(user.id))) return reply.code(403).send({ error: 'Active license required' }); }
    catch (e: any) { return reply.code(e.status || 401).send({ error: e.message }); }
    const file = String(req.params.file).replace(/\.\./g, '');
    const att = await first(db.select().from(S.messageAttachments).where(eq(S.messageAttachments.url, `/uploads/${file}`)));
    if (!att) return reply.code(404).send({ error: 'Not found' });
    let allowed = att.userId === user.id;
    if (!allowed && att.messageId) {
      const m = await first(db.select().from(S.messages).where(eq(S.messages.id, att.messageId)));
      if (m?.conversationId) allowed = !!(await convMember(m.conversationId, user.id));
      else if (m?.groupId) { const gm = await groupMember(m.groupId, user.id); allowed = !!gm && !gm.banned; }
    }
    if (!allowed && att.postId) {
      const p = await first(db.select().from(S.channelPosts).where(eq(S.channelPosts.id, att.postId)));
      if (p) { const c = await first(db.select().from(S.channels).where(eq(S.channels.id, p.channelId))); allowed = (c?.isPublic === 1 || c?.isPublic === true) || !!(await channelMember(p.channelId, user.id)); }
    }
    if (!allowed) return reply.code(403).send({ error: 'Forbidden' });
    const p = join(cfg.uploadDir, file); if (!existsSync(p)) return reply.code(404).send({ error: 'Not found' });
    return reply.type(att.mime || 'application/octet-stream').send(createReadStream(p));
  });

  // ---------- DM ----------
  app.get('/api/conversations', { preHandler: requireLicensed }, async (req: any) => {
    const mine = await db.select().from(S.conversationMembers).where(eq(S.conversationMembers.userId, req.user.id));
    const out = await Promise.all(mine.map(async (m: AnyRow) => {
      const conv = await first(db.select().from(S.conversations).where(eq(S.conversations.id, m.conversationId)));
      const members = await db.select().from(S.conversationMembers).where(eq(S.conversationMembers.conversationId, m.conversationId));
      const otherId = members.find((x: AnyRow) => x.userId !== req.user.id)?.userId;
      const msgs = await db.select().from(S.messages).where(eq(S.messages.conversationId, m.conversationId)).orderBy(desc(S.messages.createdAt)).limit(1);
      const conds: any[] = [eq(S.messages.conversationId, m.conversationId), isNull(S.messages.deletedAt), ne(S.messages.senderId, req.user.id)];
      if (m.lastReadAt) conds.push(gt(S.messages.createdAt, m.lastReadAt));
      const unread = await countOf(S.messages, and(...conds));
      return { id: conv.id, other: otherId ? await publicUser(await getUser(otherId)) : null, muted: !!m.muted, lastMessage: msgs[0] ? await serializeMessage(msgs[0]) : null, unread, updatedAt: conv.updatedAt };
    }));
    return out.filter((x: AnyRow) => x.other).sort((a: AnyRow, b: AnyRow) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
  });
  app.post('/api/conversations', { preHandler: requireLicensed }, async (req: any, reply) => {
    const b = z.object({ userId: z.string() }).parse(req.body);
    const target = await getUser(b.userId); if (!target) return reply.code(404).send({ error: 'User not found' });
    if (target.id === req.user.id) return reply.code(400).send({ error: 'Cannot message yourself' });
    const blk = await first(db.select().from(S.blockedUsers).where(or(and(eq(S.blockedUsers.blockerId, req.user.id), eq(S.blockedUsers.blockedId, target.id)), and(eq(S.blockedUsers.blockerId, target.id), eq(S.blockedUsers.blockedId, req.user.id)))));
    if (blk) return reply.code(403).send({ error: 'Blocked' });
    const myConvs = await db.select().from(S.conversationMembers).where(eq(S.conversationMembers.userId, req.user.id));
    for (const mc of myConvs) { const mem = await db.select().from(S.conversationMembers).where(eq(S.conversationMembers.conversationId, mc.conversationId)); if (mem.length === 2 && mem.some((x: AnyRow) => x.userId === target.id)) return { id: mc.conversationId, other: await publicUser(target) }; }
    const conv = await insertGet(S.conversations, {});
    await db.insert(S.conversationMembers).values([{ id: randomUUID(), conversationId: conv.id, userId: req.user.id }, { id: randomUUID(), conversationId: conv.id, userId: target.id }]);
    io.to(`user:${target.id}`).emit('conversation:new', { id: conv.id });
    return { id: conv.id, other: await publicUser(target) };
  });
  /** DB-level cursor pagination (limit+1 to compute nextCursor) — no full-table loads. */
  async function paginateQuery(table: any, filterCol: any, filterVal: string, query: any, serializer: (r: AnyRow) => Promise<AnyRow>) {
    const limit = Math.min(50, Number(query.limit || 30)); const cursor = query.cursor ? new Date(String(query.cursor)) : null;
    const conds: any[] = [eq(filterCol, filterVal)]; if (cursor) conds.push(lt(table.createdAt, cursor));
    const rows = await db.select().from(table).where(and(...conds)).orderBy(desc(table.createdAt)).limit(limit + 1);
    const page = rows.slice(0, limit);
    return { items: await Promise.all(page.map(serializer)), nextCursor: rows.length > limit && page.length ? new Date(page[page.length - 1].createdAt).toISOString() : null };
  }
  app.get('/api/conversations/:id/messages', { preHandler: requireLicensed }, async (req: any, reply) => {
    if (!(await convMember(req.params.id, req.user.id))) return reply.code(403).send({ error: 'Not a member' });
    const p = await paginateQuery(S.messages, S.messages.conversationId, req.params.id, req.query, serializeMessage);
    return { ...p, items: [...p.items].reverse() };
  });
  app.post('/api/conversations/:id/messages', { preHandler: requireLicensed }, async (req: any, reply) => {
    const b = z.object({ body: z.string().max(4000).default(''), replyToId: z.string().optional(), attachmentIds: z.array(z.string()).optional() }).parse(req.body);
    if (!b.body.trim() && !b.attachmentIds?.length) return reply.code(400).send({ error: 'Empty message' });
    try { return await createDmMessage(req.params.id, req.user, b.body, b.replyToId, b.attachmentIds); } catch (e: any) { return reply.code(e.status || 400).send({ error: e.message }); }
  });
  app.post('/api/conversations/:id/read', { preHandler: requireLicensed }, async (req: any) => { await db.update(S.conversationMembers).set({ lastReadAt: new Date() }).where(and(eq(S.conversationMembers.conversationId, req.params.id), eq(S.conversationMembers.userId, req.user.id))); io.to(`conv:${req.params.id}`).emit('read', { userId: req.user.id, conversationId: req.params.id }); return { ok: true }; });
  app.post('/api/conversations/:id/mute', { preHandler: requireLicensed }, async (req: any) => { const m = await convMember(req.params.id, req.user.id); await db.update(S.conversationMembers).set({ muted: m?.muted ? 0 : 1 }).where(and(eq(S.conversationMembers.conversationId, req.params.id), eq(S.conversationMembers.userId, req.user.id))); return { ok: true, muted: !m?.muted }; });
  app.patch('/api/messages/:id', { preHandler: requireLicensed }, async (req: any, reply) => {
    const m = await first(db.select().from(S.messages).where(eq(S.messages.id, req.params.id))); if (!m) return reply.code(404).send({ error: 'Not found' });
    if (m.senderId !== req.user.id) return reply.code(403).send({ error: 'Can only edit own messages' });
    if (m.conversationId && !(await convMember(m.conversationId, req.user.id))) return reply.code(403).send({ error: 'Forbidden' });
    if (m.groupId && !(await groupMember(m.groupId, req.user.id))) return reply.code(403).send({ error: 'Forbidden' });
    const b = z.object({ body: z.string().max(4000) }).parse(req.body);
    await db.update(S.messages).set({ body: b.body, editedAt: new Date() }).where(eq(S.messages.id, m.id));
    const updated = await serializeMessage(await first(db.select().from(S.messages).where(eq(S.messages.id, m.id)))); io.to(m.conversationId ? `conv:${m.conversationId}` : `group:${m.groupId}`).emit('message:update', updated); return updated;
  });
  app.delete('/api/messages/:id', { preHandler: requireLicensed }, async (req: any, reply) => {
    const m = await first(db.select().from(S.messages).where(eq(S.messages.id, req.params.id))); if (!m) return reply.code(404).send({ error: 'Not found' });
    if (m.senderId !== req.user.id && !['admin', 'superadmin', 'moderator'].includes(req.user.role)) return reply.code(403).send({ error: 'Can only delete own messages' });
    await db.update(S.messages).set({ deletedAt: new Date(), body: '' }).where(eq(S.messages.id, m.id));
    io.to(m.conversationId ? `conv:${m.conversationId}` : `group:${m.groupId}`).emit('message:update', await serializeMessage(await first(db.select().from(S.messages).where(eq(S.messages.id, m.id))))); return { ok: true };
  });
  app.post('/api/messages/:id/reactions', { preHandler: requireLicensed }, async (req: any, reply) => {
    const b = z.object({ emoji: z.string().min(1).max(8) }).parse(req.body);
    const m = await first(db.select().from(S.messages).where(eq(S.messages.id, req.params.id))); if (!m) return reply.code(404).send({ error: 'Not found' });
    if (m.conversationId && !(await convMember(m.conversationId, req.user.id))) return reply.code(403).send({ error: 'Forbidden' });
    if (m.groupId && !(await groupMember(m.groupId, req.user.id))) return reply.code(403).send({ error: 'Forbidden' });
    const ex = await first(db.select().from(S.messageReactions).where(and(eq(S.messageReactions.messageId, m.id), eq(S.messageReactions.userId, req.user.id), eq(S.messageReactions.emoji, b.emoji))));
    if (ex) await db.delete(S.messageReactions).where(eq(S.messageReactions.id, ex.id)); else await safeInsert(S.messageReactions, { messageId: m.id, userId: req.user.id, emoji: b.emoji });
    const updated = await serializeMessage(m); io.to(m.conversationId ? `conv:${m.conversationId}` : `group:${m.groupId}`).emit('message:update', updated); return updated;
  });

  // ---------- Groups ----------
  async function groupOut(g: AnyRow, uid: string) {
    const m = uid ? await groupMember(g.id, uid) : null;
    const members = await db.select().from(S.groupMembers).where(eq(S.groupMembers.groupId, g.id));
    const msgs = await db.select().from(S.messages).where(eq(S.messages.groupId, g.id)).orderBy(desc(S.messages.createdAt)).limit(1);
    let unread = 0;
    if (m) { const conds: any[] = [eq(S.messages.groupId, g.id), isNull(S.messages.deletedAt), ne(S.messages.senderId, uid)]; if (m.lastReadAt) conds.push(gt(S.messages.createdAt, m.lastReadAt)); unread = await countOf(S.messages, and(...conds)); }
    return { ...g, memberCount: members.length, myRole: m?.role || null, isMember: !!m, lastMessage: msgs[0] ? await serializeMessage(msgs[0]) : null, unread, owner: await publicUser(await getUser(g.ownerId)) };
  }
  app.get('/api/groups', { preHandler: requireLicensed }, async (req: any) => {
    const mine = await db.select().from(S.groupMembers).where(eq(S.groupMembers.userId, req.user.id));
    return Promise.all(mine.map(async (m: AnyRow) => { const g = await first(db.select().from(S.groups).where(eq(S.groups.id, m.groupId))); return g ? groupOut(g, req.user.id) : null; }));
  });
  app.post('/api/groups', { preHandler: requireLicensed }, async (req: any) => {
    const b = z.object({ name: z.string().min(1).max(120), description: z.string().max(500).optional(), isPublic: z.boolean().default(true), maxMembers: z.number().int().min(2).max(10000).optional(), photoUrl: z.string().optional() }).parse(req.body);
    const g = await insertGet(S.groups, { name: b.name, description: b.description || null, isPublic: b.isPublic ? 1 : 0, ownerId: req.user.id, photoUrl: b.photoUrl || null, maxMembers: b.maxMembers || 200 });
    await safeInsert(S.groupMembers, { groupId: g.id, userId: req.user.id, role: 'owner' }); return groupOut(g, req.user.id);
  });
  app.get('/api/groups/:id', { preHandler: requireLicensed }, async (req: any, reply) => { try { const { g } = await assertGroupAccess(req.params.id, req.user.id, true); return groupOut(g, req.user.id); } catch (e: any) { return reply.code(e.status || 400).send({ error: e.message }); } });
  app.patch('/api/groups/:id', { preHandler: requireLicensed }, async (req: any, reply) => {
    const m = await groupMember(req.params.id, req.user.id); if (!m || !['owner', 'admin'].includes(m.role)) return reply.code(403).send({ error: 'Admin required' });
    const b = z.object({ name: z.string().optional(), description: z.string().optional(), isPublic: z.boolean().optional(), maxMembers: z.number().optional(), photoUrl: z.string().optional() }).parse(req.body);
    const setG: AnyRow = { updatedAt: new Date() }; if (b.name !== undefined) setG.name = b.name; if (b.description !== undefined) setG.description = b.description; if (b.isPublic !== undefined) setG.isPublic = b.isPublic ? 1 : 0; if (b.maxMembers !== undefined) setG.maxMembers = b.maxMembers; if (b.photoUrl !== undefined) setG.photoUrl = b.photoUrl;
    await db.update(S.groups).set(setG).where(eq(S.groups.id, req.params.id));
    return groupOut(await first(db.select().from(S.groups).where(eq(S.groups.id, req.params.id))), req.user.id);
  });
  app.post('/api/groups/:id/join', { preHandler: requireLicensed }, async (req: any, reply) => {
    const g = await first(db.select().from(S.groups).where(eq(S.groups.id, req.params.id))); if (!g) return reply.code(404).send({ error: 'Group not found' });
    const ex = await groupMember(g.id, req.user.id); if (ex && !ex.banned) return { ok: true, already: true };
    if (ex?.banned) return reply.code(403).send({ error: 'Banned' });
    if (!g.isPublic) { await safeInsert(S.groupJoinRequests, { groupId: g.id, userId: req.user.id }); const admins = await db.select().from(S.groupMembers).where(and(eq(S.groupMembers.groupId, g.id), or(eq(S.groupMembers.role, 'owner'), eq(S.groupMembers.role, 'admin')))); currentActor = req.user.id; for (const a of admins) void notify(a.userId, 'join_request', 'Join request', `${req.user.username || 'User'} wants to join ${g.name}`, 'group', g.id); return { ok: true, pending: true }; }
    const cnt = await countOf(S.groupMembers, eq(S.groupMembers.groupId, g.id)); if (cnt >= g.maxMembers) return reply.code(400).send({ error: 'Group is full' });
    await safeInsert(S.groupMembers, { groupId: g.id, userId: req.user.id }); io.to(`group:${g.id}`).emit('group:members', { groupId: g.id }); return { ok: true };
  });
  app.post('/api/groups/join-by-invite', { preHandler: requireLicensed }, async (req: any, reply) => {
    const b = z.object({ code: z.string() }).parse(req.body);
    const inv = await first(db.select().from(S.groupInvites).where(eq(S.groupInvites.code, b.code))); if (!inv || inv.revoked || (inv.expiresAt && new Date(inv.expiresAt) < new Date())) return reply.code(404).send({ error: 'Invalid or expired invite' });
    const g = await first(db.select().from(S.groups).where(eq(S.groups.id, inv.groupId))); const ex = await groupMember(g.id, req.user.id); if (ex?.banned) return reply.code(403).send({ error: 'Banned' });
    if (!ex) await safeInsert(S.groupMembers, { groupId: g.id, userId: req.user.id }); return groupOut(g, req.user.id);
  });
  const leaveGroup = async (req: any) => { await db.delete(S.groupMembers).where(and(eq(S.groupMembers.groupId, req.params.id), eq(S.groupMembers.userId, req.user.id))); return { ok: true }; };
  app.post('/api/groups/:id/leave', { preHandler: requireLicensed }, leaveGroup);
  app.get('/api/groups/:id/members', { preHandler: requireLicensed }, async (req: any, reply) => { try { await assertGroupAccess(req.params.id, req.user.id); const rows = await db.select().from(S.groupMembers).where(eq(S.groupMembers.groupId, req.params.id)); return Promise.all(rows.map(async (m: AnyRow) => ({ ...m, user: await publicUser(await getUser(m.userId)) }))); } catch (e: any) { return reply.code(e.status).send({ error: e.message }); } });
  async function groupMod(req: any, reply: any, action: string) {
    const actor = await groupMember(req.params.id, req.user.id); if (!actor || !['owner', 'admin'].includes(actor.role)) return reply.code(403).send({ error: 'Admin required' });
    const target = await groupMember(req.params.id, req.params.userId); if (!target) return reply.code(404).send({ error: 'Member not found' });
    if (target.role === 'owner') return reply.code(400).send({ error: 'Cannot modify owner' });
    if (action === 'kick') await db.delete(S.groupMembers).where(eq(S.groupMembers.id, target.id));
    if (action === 'ban') await db.update(S.groupMembers).set({ banned: 1 }).where(eq(S.groupMembers.id, target.id));
    if (action === 'promote') await db.update(S.groupMembers).set({ role: 'admin' }).where(eq(S.groupMembers.id, target.id));
    await audit(req.user.id, `group.${action}`, req.params.id, req.params.userId); io.to(`group:${req.params.id}`).emit('group:members', { groupId: req.params.id });
    if (action !== 'promote') await disconnectUserSockets(req.params.userId); // removed/banned lose realtime access immediately
    return { ok: true };
  }
  app.post('/api/groups/:id/members/:userId/kick', { preHandler: requireLicensed }, async (req: any, reply) => groupMod(req, reply, 'kick'));
  app.post('/api/groups/:id/members/:userId/ban', { preHandler: requireLicensed }, async (req: any, reply) => groupMod(req, reply, 'ban'));
  app.post('/api/groups/:id/members/:userId/promote', { preHandler: requireLicensed }, async (req: any, reply) => groupMod(req, reply, 'promote'));
  app.post('/api/groups/:id/mute-me', { preHandler: requireLicensed }, async (req: any) => { const m = await groupMember(req.params.id, req.user.id); if (m) await db.update(S.groupMembers).set({ notifMuted: m.notifMuted ? 0 : 1 }).where(eq(S.groupMembers.id, m.id)); return { ok: true }; });
  app.get('/api/groups/:id/messages', { preHandler: requireLicensed }, async (req: any, reply) => {
    try { await assertGroupAccess(req.params.id, req.user.id); } catch (e: any) { return reply.code(e.status).send({ error: e.message }); }
    const p = await paginateQuery(S.messages, S.messages.groupId, req.params.id, req.query, serializeMessage);
    return { ...p, items: [...p.items].reverse() };
  });
  app.post('/api/groups/:id/messages', { preHandler: requireLicensed }, async (req: any, reply) => {
    const b = z.object({ body: z.string().max(4000).default(''), replyToId: z.string().optional(), attachmentIds: z.array(z.string()).optional() }).parse(req.body);
    try { return await createGroupMessage(req.params.id, req.user, b.body, b.replyToId, b.attachmentIds); } catch (e: any) { return reply.code(e.status || 400).send({ error: e.message }); }
  });
  app.post('/api/groups/:id/pin/:messageId', { preHandler: requireLicensed }, async (req: any, reply) => {
    const actor = await groupMember(req.params.id, req.user.id); if (!actor || !['owner', 'admin', 'moderator'].includes(actor.role)) return reply.code(403).send({ error: 'Admin required' });
    const m = await first(db.select().from(S.messages).where(and(eq(S.messages.id, req.params.messageId), eq(S.messages.groupId, req.params.id)))); if (!m) return reply.code(404).send({ error: 'Message not found' });
    await db.update(S.messages).set({ pinned: m.pinned ? 0 : 1 }).where(eq(S.messages.id, m.id)); return { ok: true, pinned: !m.pinned };
  });
  app.post('/api/groups/:id/read', { preHandler: requireLicensed }, async (req: any) => { await db.update(S.groupMembers).set({ lastReadAt: new Date() }).where(and(eq(S.groupMembers.groupId, req.params.id), eq(S.groupMembers.userId, req.user.id))); return { ok: true }; });
  app.post('/api/groups/:id/invites', { preHandler: requireLicensed }, async (req: any, reply) => {
    const actor = await groupMember(req.params.id, req.user.id); if (!actor || !['owner', 'admin'].includes(actor.role)) return reply.code(403).send({ error: 'Admin required' });
    const b = z.object({ expiresInDays: z.number().optional() }).parse(req.body || {}); const code = randomBytes(9).toString('base64url');
    return insertGet(S.groupInvites, { groupId: req.params.id, code, createdBy: req.user.id, expiresAt: b.expiresInDays ? new Date(Date.now() + b.expiresInDays * 864e5) : null });
  });
  app.get('/api/groups/:id/invites', { preHandler: requireLicensed }, async (req: any, reply) => { const actor = await groupMember(req.params.id, req.user.id); if (!actor || !['owner', 'admin'].includes(actor.role)) return reply.code(403).send({ error: 'Admin required' }); return db.select().from(S.groupInvites).where(eq(S.groupInvites.groupId, req.params.id)); });
  app.delete('/api/groups/:id/invites/:inviteId', { preHandler: requireLicensed }, async (req: any, reply) => { const actor = await groupMember(req.params.id, req.user.id); if (!actor || !['owner', 'admin'].includes(actor.role)) return reply.code(403).send({ error: 'Admin required' }); await db.update(S.groupInvites).set({ revoked: 1 }).where(eq(S.groupInvites.id, req.params.inviteId)); return { ok: true }; });
  app.get('/api/groups/:id/join-requests', { preHandler: requireLicensed }, async (req: any, reply) => { const actor = await groupMember(req.params.id, req.user.id); if (!actor || !['owner', 'admin'].includes(actor.role)) return reply.code(403).send({ error: 'Admin required' }); const rows = (await db.select().from(S.groupJoinRequests).where(and(eq(S.groupJoinRequests.groupId, req.params.id), eq(S.groupJoinRequests.status, 'pending')))); return Promise.all(rows.map(async (r: AnyRow) => ({ ...r, user: await publicUser(await getUser(r.userId)) }))); });
  app.patch('/api/groups/:id/join-requests/:requestId', { preHandler: requireLicensed }, async (req: any, reply) => {
    const actor = await groupMember(req.params.id, req.user.id); if (!actor || !['owner', 'admin'].includes(actor.role)) return reply.code(403).send({ error: 'Admin required' });
    const b = z.object({ action: z.enum(['approve', 'reject']) }).parse(req.body); const r = await first(db.select().from(S.groupJoinRequests).where(eq(S.groupJoinRequests.id, req.params.requestId))); if (!r) return reply.code(404).send({ error: 'Not found' });
    await db.update(S.groupJoinRequests).set({ status: b.action === 'approve' ? 'approved' : 'rejected' }).where(eq(S.groupJoinRequests.id, r.id));
    if (b.action === 'approve') await safeInsert(S.groupMembers, { groupId: req.params.id, userId: r.userId });
    currentActor = req.user.id; void notify(r.userId, 'join_result', b.action === 'approve' ? 'Join request approved' : 'Join request rejected', '', 'group', req.params.id); return { ok: true };
  });

  // ---------- Channels ----------
  async function channelOut(c: AnyRow, uid: string) {
    const m = uid ? await channelMember(c.id, uid) : null;
    const cnt = await countOf(S.channelMembers, eq(S.channelMembers.channelId, c.id));
    const posts = await db.select().from(S.channelPosts).where(eq(S.channelPosts.channelId, c.id)).orderBy(desc(S.channelPosts.createdAt)).limit(1);
    return { ...c, subscriberCount: cnt, myRole: m?.role || null, isMember: !!m, lastPost: posts[0] ? await serializePost(posts[0]) : null };
  }
  app.get('/api/channels', { preHandler: requireLicensed }, async (req: any) => {
    const mine = await db.select().from(S.channelMembers).where(eq(S.channelMembers.userId, req.user.id));
    const out = await Promise.all(mine.map(async (m: AnyRow) => { const c = await first(db.select().from(S.channels).where(eq(S.channels.id, m.channelId))); return c ? channelOut(c, req.user.id) : null; }));
    return out.filter(Boolean).sort((a: AnyRow, b: AnyRow) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  });
  app.post('/api/channels', { preHandler: requireLicensed }, async (req: any) => {
    const b = z.object({ name: z.string().min(1).max(120), description: z.string().max(500).optional(), isPublic: z.boolean().default(true), photoUrl: z.string().optional() }).parse(req.body);
    const c = await insertGet(S.channels, { name: b.name, description: b.description || null, isPublic: b.isPublic ? 1 : 0, ownerId: req.user.id, photoUrl: b.photoUrl || null });
    await safeInsert(S.channelMembers, { channelId: c.id, userId: req.user.id, role: 'owner' }); return channelOut(c, req.user.id);
  });
  app.get('/api/channels/:id', { preHandler: requireLicensed }, async (req: any, reply) => { try { const { c } = await assertChannelAccess(req.params.id, req.user.id, true); return channelOut(c, req.user.id); } catch (e: any) { return reply.code(e.status).send({ error: e.message }); } });
  app.post('/api/channels/:id/subscribe', { preHandler: requireLicensed }, async (req: any, reply) => {
    const c = await first(db.select().from(S.channels).where(eq(S.channels.id, req.params.id))); if (!c) return reply.code(404).send({ error: 'Channel not found' });
    if (!c.isPublic && !(await channelMember(c.id, req.user.id))) return reply.code(403).send({ error: 'Private channel. Use invite link.' });
    await safeInsert(S.channelMembers, { channelId: c.id, userId: req.user.id }); return { ok: true };
  });
  app.post('/api/channels/join-by-invite', { preHandler: requireLicensed }, async (req: any, reply) => {
    const b = z.object({ code: z.string() }).parse(req.body); const inv = await first(db.select().from(S.channelInvites).where(eq(S.channelInvites.code, b.code))); if (!inv || inv.revoked || (inv.expiresAt && new Date(inv.expiresAt) < new Date())) return reply.code(404).send({ error: 'Invalid invite' });
    await safeInsert(S.channelMembers, { channelId: inv.channelId, userId: req.user.id }); return channelOut(await first(db.select().from(S.channels).where(eq(S.channels.id, inv.channelId))), req.user.id);
  });
  app.post('/api/channels/:id/unsubscribe', { preHandler: requireLicensed }, async (req: any) => { await db.delete(S.channelMembers).where(and(eq(S.channelMembers.channelId, req.params.id), eq(S.channelMembers.userId, req.user.id))); return { ok: true }; });
  app.get('/api/channels/:id/posts', { preHandler: requireLicensed }, async (req: any, reply) => {
    try { await assertChannelAccess(req.params.id, req.user.id, true); } catch (e: any) { return reply.code(e.status).send({ error: e.message }); }
    const p = await paginateQuery(S.channelPosts, S.channelPosts.channelId, req.params.id, req.query, serializePost);
    return { ...p, items: [...p.items].reverse() };
  });
  app.post('/api/channels/:id/posts', { preHandler: requireLicensed }, async (req: any, reply) => {
    const m = await channelMember(req.params.id, req.user.id); if (!m || !['owner', 'admin'].includes(m.role)) return reply.code(403).send({ error: 'Only channel admins can publish' });
    const b = z.object({ body: z.string().max(8000).default(''), attachmentIds: z.array(z.string()).optional() }).parse(req.body);
    const post = await insertGet(S.channelPosts, { channelId: req.params.id, authorId: req.user.id, body: b.body });
    await linkAttachments(b.attachmentIds, req.user.id, 'post', post.id);
    const subs = await db.select().from(S.channelMembers).where(eq(S.channelMembers.channelId, req.params.id)); currentActor = req.user.id; void notifyMany(subs.filter((s: AnyRow) => s.userId !== req.user.id && !s.notifMuted).map((s: AnyRow) => s.userId), 'channel_post', 'New channel post', b.body.slice(0, 120), 'channel', req.params.id);
    const out = await serializePost(post); io.to(`channel:${req.params.id}`).emit('post', out); return out;
  });
  app.post('/api/channels/:id/posts/:postId/view', { preHandler: requireLicensed }, async (req: any) => { await db.update(S.channelPosts).set({ views: sql`${S.channelPosts.views} + 1` }).where(eq(S.channelPosts.id, req.params.postId)); return { ok: true }; });
  app.post('/api/channels/:id/posts/:postId/pin', { preHandler: requireLicensed }, async (req: any, reply) => { const m = await channelMember(req.params.id, req.user.id); if (!m || !['owner', 'admin'].includes(m.role)) return reply.code(403).send({ error: 'Admin required' }); const p = await first(db.select().from(S.channelPosts).where(eq(S.channelPosts.id, req.params.postId))); if (!p) return reply.code(404).send({ error: 'Post not found' }); await db.update(S.channelPosts).set({ pinned: p.pinned ? 0 : 1 }).where(eq(S.channelPosts.id, p.id)); return { ok: true }; });
  app.post('/api/channels/:id/posts/:postId/reactions', { preHandler: requireLicensed }, async (req: any, reply) => {
    const b = z.object({ emoji: z.string().min(1).max(8) }).parse(req.body); const p = await first(db.select().from(S.channelPosts).where(eq(S.channelPosts.id, req.params.postId))); if (!p) return reply.code(404).send({ error: 'Post not found' });
    if (!(await channelMember(req.params.id, req.user.id))) return reply.code(403).send({ error: 'Subscribe first' });
    const ex = await first(db.select().from(S.messageReactions).where(and(eq(S.messageReactions.postId, p.id), eq(S.messageReactions.userId, req.user.id), eq(S.messageReactions.emoji, b.emoji))));
    if (ex) await db.delete(S.messageReactions).where(eq(S.messageReactions.id, ex.id)); else await safeInsert(S.messageReactions, { postId: p.id, userId: req.user.id, emoji: b.emoji });
    return serializePost(await first(db.select().from(S.channelPosts).where(eq(S.channelPosts.id, p.id))));
  });
  app.get('/api/channels/:id/members', { preHandler: requireLicensed }, async (req: any, reply) => { const m = await channelMember(req.params.id, req.user.id); if (!m || !['owner', 'admin'].includes(m.role)) return reply.code(403).send({ error: 'Admin required' }); const rows = await db.select().from(S.channelMembers).where(eq(S.channelMembers.channelId, req.params.id)); return Promise.all(rows.map(async (x: AnyRow) => ({ ...x, user: await publicUser(await getUser(x.userId)) }))); });
  app.post('/api/channels/:id/invites', { preHandler: requireLicensed }, async (req: any, reply) => { const m = await channelMember(req.params.id, req.user.id); if (!m || !['owner', 'admin'].includes(m.role)) return reply.code(403).send({ error: 'Admin required' }); const code = randomBytes(9).toString('base64url'); return insertGet(S.channelInvites, { channelId: req.params.id, code, createdBy: req.user.id }); });
  app.delete('/api/channels/:id/invites/:inviteId', { preHandler: requireLicensed }, async (req: any, reply) => { const m = await channelMember(req.params.id, req.user.id); if (!m || !['owner', 'admin'].includes(m.role)) return reply.code(403).send({ error: 'Admin required' }); await db.update(S.channelInvites).set({ revoked: 1 }).where(eq(S.channelInvites.id, req.params.inviteId)); return { ok: true }; });

  // ---------- Discover / notifications ----------
  app.get('/api/discover', { preHandler: requireLicensed }, async (req: any) => {
    const q = String(req.query.q || ''); const type = String(req.query.type || 'all'); const limit = Math.min(50, Number(req.query.limit || 20));
    const likeQ = `%${q}%`;
    let userRows: AnyRow[] = [], groupRows: AnyRow[] = [], channelRows: AnyRow[] = [];
    if (type === 'all' || type === 'users') { const cond = q ? or(like(S.users.username, likeQ), like(S.users.firstName, likeQ)) : undefined; userRows = await db.select().from(S.users).where(cond).limit(100); }
    if (type === 'all' || type === 'groups') { const cond = q ? and(eq(S.groups.isPublic, 1), like(S.groups.name, likeQ)) : eq(S.groups.isPublic, 1); groupRows = await db.select().from(S.groups).where(cond).limit(100); }
    if (type === 'all' || type === 'channels') { const cond = q ? and(eq(S.channels.isPublic, 1), like(S.channels.name, likeQ)) : eq(S.channels.isPublic, 1); channelRows = await db.select().from(S.channels).where(cond).limit(100); }
    return {
      users: (await Promise.all(userRows.filter((u: AnyRow) => u.id !== req.user.id && !u.suspended).slice(0, limit).map(publicUser))),
      groups: await Promise.all(groupRows.slice(0, limit).map((g: AnyRow) => groupOut(g, req.user.id))),
      channels: await Promise.all(channelRows.slice(0, limit).map((c: AnyRow) => channelOut(c, req.user.id))),
    };
  });
  app.get('/api/notifications', { preHandler: requireLicensed }, async (req: any) => db.select().from(S.notifications).where(eq(S.notifications.userId, req.user.id)).orderBy(desc(S.notifications.createdAt)).limit(100));
  app.patch('/api/notifications/read', { preHandler: requireLicensed }, async (req: any) => { await db.update(S.notifications).set({ isRead: 1 }).where(and(eq(S.notifications.userId, req.user.id), eq(S.notifications.isRead, 0))); return { ok: true }; });
  app.patch('/api/notifications/:id/read', { preHandler: requireLicensed }, async (req: any) => { await db.update(S.notifications).set({ isRead: 1 }).where(and(eq(S.notifications.id, req.params.id), eq(S.notifications.userId, req.user.id))); return { ok: true }; });

  // ---------- Admin ----------
  app.get('/api/admin/stats', { preHandler: requireAdmin }, async () => {
    const activated = await countOf(S.licenses, eq(S.licenses.status, 'active'));
    const totalLic = await countOf(S.licenses); const usedLic = activated + await countOf(S.licenses, eq(S.licenses.status, 'expired'));
    return { totalUsers: await countOf(S.users), activatedUsers: activated, activeUsers: presence.localCount(), suspendedUsers: await countOf(S.users, eq(S.users.suspended, 1)), totalConversations: await countOf(S.conversations), totalGroups: await countOf(S.groups), totalChannels: await countOf(S.channels), totalMessages: (await countOf(S.messages)) + (await countOf(S.channelPosts)), totalLicenses: totalLic, licenseUsage: totalLic ? Math.round((usedLic / totalLic) * 100) : 0, unusedLicenses: await countOf(S.licenses, eq(S.licenses.status, 'unused')), revokedLicenses: await countOf(S.licenses, eq(S.licenses.status, 'revoked')) };
  });
  app.get('/api/admin/licenses', { preHandler: requireAdmin }, async (req: any) => {
    const q = String(req.query.q || ''); const status = String(req.query.status || '');
    let rows = await db.select().from(S.licenses).orderBy(desc(S.licenses.createdAt));
    if (status) rows = rows.filter((r: AnyRow) => r.status === status);
    if (q) rows = rows.filter((r: AnyRow) => r.keyPrefix.toLowerCase().includes(q.toLowerCase()) || r.id.includes(q));
    return Promise.all(rows.map(async (r: AnyRow) => { const { keyHash, ...rest } = r; return { ...rest, boundUser: r.boundUserId ? await publicUser(await getUser(r.boundUserId)) : null }; }));
  });
  app.post('/api/admin/licenses', { preHandler: requireAdmin }, async (req: any) => {
    const b = z.object({ count: z.number().int().min(1).max(100).default(1), expiresAt: z.string().optional(), lifetime: z.boolean().optional(), note: z.string().optional() }).parse(req.body || {});
    const keys: string[] = []; const created: AnyRow[] = [];
    for (let i = 0; i < b.count; i++) { const raw = generateLicenseKey(); keys.push(raw); created.push(await insertGet(S.licenses, { keyHash: hashLicenseKey(raw), keyPrefix: licensePrefix(raw), status: 'unused', expiresAt: b.lifetime ? null : b.expiresAt ? new Date(b.expiresAt) : null, createdBy: req.user.id, note: b.note })); }
    await audit(req.user.id, 'license.generate', created.map((c: AnyRow) => c.id).join(','), `count=${b.count}`);
    return { keys, licenses: created.map(({ keyHash, ...rest }: AnyRow) => rest) }; // raw keys shown ONCE, hash never returned
  });
  app.post('/api/admin/licenses/:id/revoke', { preHandler: requireAdmin }, async (req: any, reply) => {
    const lic = await first(db.select().from(S.licenses).where(eq(S.licenses.id, req.params.id))); if (!lic) return reply.code(404).send({ error: 'Not found' });
    await db.update(S.licenses).set({ status: 'revoked', revokedAt: new Date() }).where(eq(S.licenses.id, lic.id)); await audit(req.user.id, 'license.revoke', lic.id);
    if (lic.boundUserId) await disconnectUserSockets(lic.boundUserId); // immediate realtime cut-off
    return { ok: true };
  });
  app.patch('/api/admin/licenses/:id', { preHandler: requireAdmin }, async (req: any) => {
    const b = z.object({ expiresAt: z.string().nullable().optional(), lifetime: z.boolean().optional() }).parse(req.body);
    const setL: AnyRow = {}; if (b.lifetime) setL.expiresAt = null; else if (b.expiresAt !== undefined) setL.expiresAt = b.expiresAt ? new Date(b.expiresAt) : null;
    if (Object.keys(setL).length) await db.update(S.licenses).set(setL).where(eq(S.licenses.id, req.params.id));
    await audit(req.user.id, 'license.update', req.params.id); return { ok: true };
  });
  app.get('/api/admin/users', { preHandler: requireModerator }, async (req: any) => { const q = String(req.query.q || ''); let rows = await db.select().from(S.users).orderBy(desc(S.users.createdAt)); if (q) rows = rows.filter((u: AnyRow) => (u.username || '').includes(q) || String(u.telegramId).includes(q)); return Promise.all(rows.map(publicUser)); });
  app.post('/api/admin/users/:id/suspend', { preHandler: requireAdmin }, async (req: any) => { await db.update(S.users).set({ suspended: 1 }).where(eq(S.users.id, req.params.id)); await audit(req.user.id, 'user.suspend', req.params.id); await disconnectUserSockets(req.params.id); return { ok: true }; });
  app.post('/api/admin/users/:id/reactivate', { preHandler: requireAdmin }, async (req: any) => { await db.update(S.users).set({ suspended: 0 }).where(eq(S.users.id, req.params.id)); await audit(req.user.id, 'user.reactivate', req.params.id); return { ok: true }; });
  app.patch('/api/admin/users/:id/role', { preHandler: requireAdmin }, async (req: any, reply) => { const b = z.object({ role: z.enum(['user', 'moderator', 'admin', 'superadmin']) }).parse(req.body); if (req.user.role !== 'superadmin') return reply.code(403).send({ error: 'Only superadmin can change roles' }); await db.update(S.users).set({ role: b.role }).where(eq(S.users.id, req.params.id)); await audit(req.user.id, 'user.role', req.params.id, b.role); return { ok: true }; });
  app.get('/api/admin/groups', { preHandler: requireModerator }, async () => { const rows = await db.select().from(S.groups).orderBy(desc(S.groups.createdAt)); return Promise.all(rows.map((g: AnyRow) => groupOut(g, ''))); });
  app.get('/api/admin/channels', { preHandler: requireModerator }, async () => { const rows = await db.select().from(S.channels).orderBy(desc(S.channels.createdAt)); return Promise.all(rows.map((c: AnyRow) => channelOut(c, ''))); });
  app.delete('/api/admin/groups/:id', { preHandler: requireAdmin }, async (req: any) => { await db.delete(S.groups).where(eq(S.groups.id, req.params.id)); await audit(req.user.id, 'group.delete', req.params.id); return { ok: true }; });
  app.delete('/api/admin/channels/:id', { preHandler: requireAdmin }, async (req: any) => { await db.delete(S.channels).where(eq(S.channels.id, req.params.id)); await audit(req.user.id, 'channel.delete', req.params.id); return { ok: true }; });
  app.get('/api/admin/reports', { preHandler: requireModerator }, async () => { const rows = await db.select().from(S.moderationReports).orderBy(desc(S.moderationReports.createdAt)); return Promise.all(rows.map(async (r: AnyRow) => ({ ...r, reporter: await publicUser(await getUser(r.reporterId)) }))); });
  app.patch('/api/admin/reports/:id', { preHandler: requireModerator }, async (req: any) => { const b = z.object({ status: z.enum(['open', 'resolved', 'dismissed']) }).parse(req.body); await db.update(S.moderationReports).set({ status: b.status }).where(eq(S.moderationReports.id, req.params.id)); await audit(req.user.id, 'report.update', req.params.id, b.status); return { ok: true }; });
  app.get('/api/admin/audit-logs', { preHandler: requireAdmin }, async () => db.select().from(S.auditLogs).orderBy(desc(S.auditLogs.createdAt)).limit(200));
  app.get('/api/admin/config', { preHandler: requireAdmin }, async () => db.select().from(S.systemConfig));
  app.patch('/api/admin/config', { preHandler: requireAdmin }, async (req: any) => {
    const b = z.object({ key: z.string(), value: z.string() }).parse(req.body);
    if (handle.dialect === 'mysql') await db.insert(S.systemConfig).values({ key: b.key, value: b.value, updatedAt: new Date() }).onDuplicateKeyUpdate({ set: { value: b.value, updatedAt: new Date() } });
    else await db.insert(S.systemConfig).values({ key: b.key, value: b.value, updatedAt: new Date() }).onConflictDoUpdate({ target: S.systemConfig.key, set: { value: b.value, updatedAt: new Date() } });
    await audit(req.user.id, 'config.update', b.key, b.value); return { ok: true };
  });
  app.get('/api/admin/roles', { preHandler: requireAdmin }, async () => { const roles = await db.select().from(S.adminRoles); return Promise.all(roles.map(async (r: AnyRow) => ({ ...r, permissions: (await db.select().from(S.adminPermissions).where(eq(S.adminPermissions.roleId, r.id))).map((p: AnyRow) => p.permission) }))); });

  // ---------- Telegram webhook ----------
  app.post('/telegram/webhook', async (req: any, reply) => {
    if (cfg.webhookSecret && req.headers['x-telegram-bot-api-secret-token'] !== cfg.webhookSecret) return reply.code(401).send({ error: 'Bad secret' });
    const update = req.body as any; const msg = update?.message; if (!msg?.text) return { ok: true };
    const chatId = msg.chat.id;
    const keyboard = { inline_keyboard: [[{ text: '🚀 Open Mini App', web_app: { url: cfg.miniAppUrl } }]] };
    let text = `👋 Welcome to Telegram Social!\n\nTap below to open the Mini App, activate your license key, then enjoy free private chats, groups and channels.`;
    if (msg.text.startsWith('/start')) text = `👋 Welcome${msg.from?.first_name ? ' ' + msg.from.first_name : ''} to Telegram Social!\nTap the button to open the Mini App and activate your license.`;
    else if (msg.text.startsWith('/help')) text = 'Commands:\n/start — open the app\n/help — this help\n\nUse the Mini App button to chat.';
    else if (msg.text.startsWith('/app')) text = 'Open the Mini App:';
    if (cfg.botToken) { try { await fetch(`https://api.telegram.org/bot${cfg.botToken}/sendMessage`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: chatId, text, reply_markup: keyboard }) }); } catch {} }
    return { ok: true };
  });
  app.get('/api/telegram/bot-info', async () => ({ configured: !!cfg.botToken, username: cfg.botUsername, miniAppUrl: cfg.miniAppUrl }));

  app.post('/api/admin/cleanup-orphans', { preHandler: requireAdmin }, async (req: any) => {
    const b = z.object({ olderThanHours: z.number().min(0).max(8760).default(24) }).parse(req.body || {});
    const cutoff = new Date(Date.now() - b.olderThanHours * 3600e3);
    const rows = await db.select().from(S.messageAttachments);
    let deleted = 0;
    for (const att of rows) {
      if (att.messageId || att.postId) continue;
      if (new Date(att.createdAt) > cutoff) continue;
      if (att.url && att.url.startsWith('/uploads/')) { try { const fs = await import('node:fs'); fs.unlinkSync(join(cfg.uploadDir, att.url.slice('/uploads/'.length).replace(/\.\./g, ''))); } catch {} }
      await db.delete(S.messageAttachments).where(eq(S.messageAttachments.id, att.id)); deleted++;
    }
    await audit(req.user.id, 'attachments.cleanup-orphans', undefined, `deleted=${deleted}`);
    return { ok: true, deleted };
  });
  const eld = monitorEventLoopDelay({ resolution: 20 }); eld.enable();
  app.get('/api/admin/metrics', { preHandler: requireAdmin }, async () => {
    const mem = process.memoryUsage();
    let socketClients = 0; try { socketClients = (await io.fetchSockets()).length; } catch {}
    return { uptimeSec: Math.round(process.uptime()), memory: { rss: mem.rss, heapUsed: mem.heapUsed, heapTotal: mem.heapTotal }, eventLoopDelayMs: { p50: Math.round(eld.percentile(50) / 1e6), p95: Math.round(eld.percentile(95) / 1e6), p99: Math.round(eld.percentile(99) / 1e6) }, socketClients, presenceLocal: presence.localCount(), dialect: handle.dialect, redisConfigured: !!cfg.redisUrl };
  });
  app.setErrorHandler((e: any, req, reply) => {
    if (e?.name === 'ZodError') return reply.code(400).send({ error: e.errors?.[0]?.message || 'Validation error' });
    const status = e.status || 500;
    if (status >= 500) reply.log.error(e); // full detail server-side only
    reply.code(status).send({ error: status >= 500 && cfg.appEnv === 'production' ? 'Server error' : (e.message || 'Server error') });
  });

  // ---------- Socket.IO ----------
  io.use(async (socket, next) => {
    try {
      const token = (socket.handshake.auth?.token as string) || String(socket.handshake.query?.token || '');
      const payload = token ? verifyJwt(token, cfg.jwtSecret) : null; if (!payload?.sub) return next(new Error('Unauthorized'));
      const u = await getUser(String(payload.sub)); if (!u || u.suspended) return next(new Error('Forbidden'));
      if (!(await hasActiveLicense(u.id))) return next(new Error('License required'));
      (socket.data as any).user = u; next();
    } catch (e: any) { next(e); }
  });
  io.on('connection', (socket) => {
    const u: AnyRow = (socket.data as any).user;
    void presence.connect(u.id);
    const heartbeat = setInterval(() => { void presence.heartbeat(u.id); }, 30000); heartbeat.unref?.();
    socket.join(`user:${u.id}`);
    void (async () => {
      (await db.select().from(S.conversationMembers).where(eq(S.conversationMembers.userId, u.id))).forEach((m: AnyRow) => socket.join(`conv:${m.conversationId}`));
      (await db.select().from(S.groupMembers).where(eq(S.groupMembers.userId, u.id))).forEach((m: AnyRow) => socket.join(`group:${m.groupId}`));
      (await db.select().from(S.channelMembers).where(eq(S.channelMembers.userId, u.id))).forEach((m: AnyRow) => socket.join(`channel:${m.channelId}`));
    })();
    socket.emit('presence', { userId: u.id, online: true });
    socket.on('typing', (p: any) => { const room = p?.conversationId ? `conv:${p.conversationId}` : p?.groupId ? `group:${p.groupId}` : null; if (room) { void presence.setTyping(room, u.id); socket.to(room).emit('typing', { userId: u.id, ...p }); } });
    socket.on('message:send', async (p: any, ack?: (r: any) => void) => {
      try {
        let out: any;
        if (p.conversationId) out = await createDmMessage(p.conversationId, u, String(p.body || ''), p.replyToId, p.attachmentIds);
        else if (p.groupId) out = await createGroupMessage(p.groupId, u, String(p.body || ''), p.replyToId, p.attachmentIds);
        else throw new Error('Missing target');
        ack?.({ ok: true, message: out });
      } catch (e: any) { ack?.({ ok: false, error: e.message }); }
    });
    socket.on('message:read', (p: any) => { void (async () => {
      if (p.conversationId) await db.update(S.conversationMembers).set({ lastReadAt: new Date() }).where(and(eq(S.conversationMembers.conversationId, p.conversationId), eq(S.conversationMembers.userId, u.id)));
      if (p.groupId) await db.update(S.groupMembers).set({ lastReadAt: new Date() }).where(and(eq(S.groupMembers.groupId, p.groupId), eq(S.groupMembers.userId, u.id)));
    })(); });
    socket.on('disconnect', () => { clearInterval(heartbeat); void presence.disconnect(u.id); void (async () => { if (!presence.isOnline(u.id)) await db.update(S.users).set({ lastSeenAt: new Date() }).where(eq(S.users.id, u.id)); })(); });
  });

  return { app, io, db, cfg, handle, presence, redis };
}
export type CreatedApp = Awaited<ReturnType<typeof createApp>>;
