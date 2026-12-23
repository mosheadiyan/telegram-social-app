import { createHmac, createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

// ---- License keys: raw shown once, only hash stored ----
export function generateLicenseKey(): string {
  const pick = (n: number) => Array.from({ length: n }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[randomBytes(1)[0] % 32]).join('');
  return `TG-${pick(4)}-${pick(4)}-${pick(4)}-${pick(4)}`;
}
export const hashLicenseKey = (raw: string) => sha256(raw.trim().toUpperCase().replace(/\s+/g, ''));
export const licensePrefix = (raw: string) => raw.trim().toUpperCase().slice(0, 8);

// ---- JWT (HS256, no extra dep) ----
const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64url');
export function signJwt(payload: Record<string, unknown>, secret: string, ttlSec = 7 * 24 * 3600): string {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  // jti makes every token unique: same-second re-logins must not collide on
  // user_sessions.token_hash UNIQUE (observed as production 500 on repeat login).
  const body = b64url(JSON.stringify({ ...payload, jti: randomBytes(16).toString('hex'), iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + ttlSec }));
  const sig = createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}
export function verifyJwt(token: string, secret: string): Record<string, unknown> | null {
  const parts = token.split('.'); if (parts.length !== 3) return null;
  const [h, b, s] = parts;
  const expected = createHmac('sha256', secret).update(`${h}.${b}`).digest();
  let given: Buffer; try { given = Buffer.from(s, 'base64url'); } catch { return null; }
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(b, 'base64url').toString());
    if (!payload.exp || payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch { return null; }
}

// ---- Telegram initData validation (official procedure) ----
// https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
export interface TelegramUser { id: number; is_bot?: boolean; first_name?: string; last_name?: string; username?: string; photo_url?: string; language_code?: string }
export function validateTelegramInitData(initData: string, botToken: string, maxAgeSec = 86400): { user: TelegramUser; authDate: number } | null {
  if (!initData || !botToken) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get('hash'); if (!hash) return null;
  params.delete('hash');
  const dataCheckString = [...params.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('\n');
  const secretKey = createHmac('sha256', 'WebAppData').update(botToken).digest();
  const expected = createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
  try {
    const a = Buffer.from(expected, 'hex'), b = Buffer.from(hash, 'hex');
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  } catch { return null; }
  const authDate = Number(params.get('auth_date') || 0);
  if (!authDate || Math.abs(Date.now() / 1000 - authDate) > maxAgeSec) return null;
  try {
    const user = JSON.parse(params.get('user') || '{}') as TelegramUser;
    if (!user.id) return null;
    return { user, authDate };
  } catch { return null; }
}

// Test helper: build a correctly-signed initData string (used only in tests)
export function signInitDataForTest(user: TelegramUser, botToken: string, authDate = Math.floor(Date.now() / 1000)): string {
  const params = new URLSearchParams({ user: JSON.stringify(user), auth_date: String(authDate), query_id: 'TEST' });
  const entries = [...params.entries()].sort(([a], [b]) => a.localeCompare(b));
  const dcs = entries.map(([k, v]) => `${k}=${v}`).join('\n');
  const secretKey = createHmac('sha256', 'WebAppData').update(botToken).digest();
  const hash = createHmac('sha256', secretKey).update(dcs).digest('hex');
  return `${params.toString()}&hash=${hash}`;
}

export const newId = () => randomUUIDSafe();
import { randomUUID } from 'node:crypto';
function randomUUIDSafe() { return randomUUID(); }
export function isLicenseActiveAt(status: string, expiresAt: Date | null | undefined, now = new Date()): boolean {
  if (status !== 'active') return false;
  if (expiresAt && new Date(expiresAt).getTime() < now.getTime()) return false;
  return true;
}
