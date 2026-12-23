import { Redis } from 'ioredis';

/** Redis-backed (or in-memory fallback) presence, rate limiting and typing state.
 *  Memory fallback keeps single-instance local development working without Redis. */

export function createRedisClient(url: string): Redis | null {
  if (!url) return null;
  const c = new Redis(url, { maxRetriesPerRequest: 3, lazyConnect: true, enableReadyCheck: true, retryStrategy: (times) => Math.min(times * 250, 2000) });
  c.on('error', (e) => console.error('[redis]', e.message));
  return c;
}

export class RateLimiter {
  private mem = new Map<string, { count: number; resetAt: number }>();
  constructor(private redis: Redis | null) {}
  /** fixed-window; returns true if within limit */
  async check(key: string, limit: number, windowSec = 60): Promise<boolean> {
    if (this.redis) {
      try {
        const bucket = Math.floor(Date.now() / 1000 / windowSec);
        const rkey = `rl:${key}:${bucket}`;
        const n = await this.redis.incr(rkey);
        if (n === 1) await this.redis.expire(rkey, windowSec);
        return n <= limit;
      } catch { /* fall through to memory */ }
    }
    const now = Date.now(); const ent = this.mem.get(key);
    if (!ent || ent.resetAt <= now) { this.mem.set(key, { count: 1, resetAt: now + windowSec * 1000 }); return true; }
    ent.count++; return ent.count <= limit;
  }
}

export class PresenceStore {
  private local = new Map<string, number>();
  private remoteCache = new Set<string>();
  private timer: NodeJS.Timeout | null = null;
  constructor(private redis: Redis | null) {
    if (redis) {
      this.timer = setInterval(() => { void this.refresh(); }, 3000);
      this.timer.unref?.();
      void this.refresh();
    }
  }
  private async refresh() {
    if (!this.redis) return;
    try { const members = await this.redis.smembers('presence:users'); this.remoteCache = new Set(members); } catch {}
  }
  async connect(userId: string) {
    this.local.set(userId, (this.local.get(userId) || 0) + 1);
    this.remoteCache.add(userId);
    if (this.redis) {
      try { await this.redis.sadd('presence:users', userId); await this.redis.set(`presence:${userId}`, '1', 'EX', 90); } catch {}
    }
  }
  async disconnect(userId: string) {
    const n = (this.local.get(userId) || 1) - 1;
    if (n <= 0) {
      this.local.delete(userId);
      if (this.redis) { try { await this.redis.srem('presence:users', userId); await this.redis.del(`presence:${userId}`); } catch {} }
      else this.remoteCache.delete(userId);
    } else this.local.set(userId, n);
    if (n > 0 && this.redis) { try { await this.redis.set(`presence:${userId}`, '1', 'EX', 90); } catch {} }
  }
  async heartbeat(userId: string) {
    if (this.redis) { try { await this.redis.set(`presence:${userId}`, '1', 'EX', 90); await this.redis.sadd('presence:users', userId); } catch {} }
  }
  isOnline(userId: string): boolean { return this.local.has(userId) || this.remoteCache.has(userId); }
  localCount(): number { return this.local.size; }
  async setTyping(room: string, userId: string) {
    if (this.redis) { try { await this.redis.set(`typing:${room}:${userId}`, '1', 'EX', 3); } catch {} }
  }
  dispose() { if (this.timer) clearInterval(this.timer); }
}
