import { mkdirSync } from 'node:fs';
import Database from 'better-sqlite3';
import { drizzle as drizzleSqlite } from 'drizzle-orm/better-sqlite3';
import { migrate as migrateSqlite } from 'drizzle-orm/better-sqlite3/migrator';
import mysql from 'mysql2/promise';
import { drizzle as drizzleMysql } from 'drizzle-orm/mysql2';
import { migrate as migrateMysql } from 'drizzle-orm/mysql2/migrator';
import { sql } from 'drizzle-orm';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as sqliteSchema from './db/schema.js';
import * as mysqlSchema from './db/schema.mysql.js';

export type Dialect = 'sqlite' | 'mysql';

export interface AppConfig {
  botToken: string; webhookSecret: string; botUsername: string; miniAppUrl: string;
  databaseUrl: string; redisUrl: string; jwtSecret: string;
  storageEndpoint: string; storageBucket: string; storageAccessKey: string; storageSecretKey: string; storagePublicUrl: string;
  adminBootstrapSecret: string; adminTelegramIds: string[]; appEnv: string; port: number; webOrigin: string;
  uploadDir: string; maxUploadMb: number; migrationsFolder: string; mysqlMigrationsFolder: string;
  dbPoolSize: number;
}
export function dialectOf(databaseUrl: string): Dialect {
  return /^(mysql|mariadb):\/\//i.test(databaseUrl) ? 'mysql' : 'sqlite';
}
export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const here = dirname(fileURLToPath(import.meta.url)); // src/ or dist/
  const apiRoot = resolve(here, '..');
  // Compose DATABASE_URL from parts when only DB_HOST/DB_USER/DB_PASSWORD/DB_NAME are set
  // (Render private-service wiring: host + password referenced from the MariaDB service).
  if (!process.env.DATABASE_URL && process.env.DB_HOST) {
    const user = encodeURIComponent(process.env.DB_USER || 'tg');
    const pass = encodeURIComponent(process.env.DB_PASSWORD || process.env.MARIADB_PASSWORD || '');
    const port = process.env.DB_PORT || '3306';
    const name = process.env.DB_NAME || 'tgsocial';
    // Render private networking: bare service names resolve as <name>.internal (ENOTFOUND otherwise).
    let dbHost = process.env.DB_HOST;
    if (!dbHost.includes('.') && dbHost !== 'localhost') dbHost = `${dbHost}.internal`;
    process.env.DATABASE_URL = `mysql://${user}:${pass}@${dbHost}:${port}/${name}`;
  }
  return {
    botToken: process.env.BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN || '',
    webhookSecret: process.env.TELEGRAM_WEBHOOK_SECRET || '',
    botUsername: process.env.TELEGRAM_BOT_USERNAME || '',
    miniAppUrl: process.env.MINI_APP_URL || 'http://localhost:5173',
    databaseUrl: process.env.DATABASE_URL || 'file:./data/app.db',
    redisUrl: process.env.REDIS_URL || '',
    jwtSecret: process.env.JWT_SECRET || 'dev-only-change-me-secret-at-least-32-characters-long',
    storageEndpoint: process.env.STORAGE_ENDPOINT || '', storageBucket: process.env.STORAGE_BUCKET || '',
    storageAccessKey: process.env.STORAGE_ACCESS_KEY || '', storageSecretKey: process.env.STORAGE_SECRET_KEY || '',
    storagePublicUrl: process.env.STORAGE_PUBLIC_URL || '',
    adminBootstrapSecret: process.env.ADMIN_BOOTSTRAP_SECRET || '',
    adminTelegramIds: (process.env.ADMIN_TELEGRAM_IDS || '').split(',').map((s) => s.trim()).filter(Boolean),
    appEnv: process.env.APP_ENV || (process.env.NODE_ENV === 'production' ? 'production' : 'development'),
    port: Number(process.env.PORT || process.env.API_PORT || 3001),
    webOrigin: process.env.WEB_ORIGIN || 'http://localhost:5173',
    uploadDir: process.env.UPLOAD_DIR || join(apiRoot, 'data', 'uploads'),
    maxUploadMb: Number(process.env.MAX_UPLOAD_MB || 50),
    migrationsFolder: join(apiRoot, 'drizzle'),
    mysqlMigrationsFolder: join(apiRoot, 'drizzle-mysql'),
    dbPoolSize: Number(process.env.DB_POOL_SIZE || 10),
    ...overrides,
  };
}

/** Production environment validation. Throws in production on insecure/missing secrets. */
export function validateEnv(cfg: AppConfig): string[] {
  const issues: string[] = [];
  if (cfg.jwtSecret.length < 32 || /change-me|dev-only|placeholder/i.test(cfg.jwtSecret)) issues.push('JWT_SECRET must be a random secret of at least 32 characters (not the example placeholder)');
  if (cfg.appEnv === 'production') {
    if (!cfg.botToken) issues.push('BOT_TOKEN is required in production');
    if (!cfg.webhookSecret) issues.push('TELEGRAM_WEBHOOK_SECRET is required in production');
    if (!cfg.miniAppUrl.startsWith('https://')) issues.push('MINI_APP_URL must be an https:// URL in production');
    if (!cfg.adminBootstrapSecret && cfg.adminTelegramIds.length === 0) issues.push('Set ADMIN_BOOTSTRAP_SECRET or ADMIN_TELEGRAM_IDS to bootstrap the first admin');
  }
  if (cfg.appEnv === 'production' && issues.length) throw new Error(`Production environment validation failed:\n - ${issues.join('\n - ')}`);
  return issues;
}

export interface DbHandle { db: any; dialect: Dialect; schema: any; close: () => Promise<void>; ping: () => Promise<boolean> }

export async function createDb(cfg: AppConfig): Promise<DbHandle> {
  const dialect = dialectOf(cfg.databaseUrl);
  if (dialect === 'mysql') {
    const host = (() => { try { return new URL(cfg.databaseUrl).hostname; } catch { return ''; } })();
    const isLocal = ['127.0.0.1', 'localhost', '::1'].includes(host);
    const pool = mysql.createPool({ uri: cfg.databaseUrl, connectionLimit: cfg.dbPoolSize, waitForConnections: true, enableKeepAlive: true, keepAliveInitialDelay: 10000, multipleStatements: false, allowPublicKeyRetrieval: isLocal });
    const db = drizzleMysql(pool, { schema: mysqlSchema, mode: 'default' });
    await migrateMysql(db, { migrationsFolder: cfg.mysqlMigrationsFolder });
    return {
      db, dialect, schema: mysqlSchema,
      close: async () => { await pool.end(); },
      ping: async () => { try { await Promise.race([db.execute(sql`SELECT 1`), new Promise((_, rej) => setTimeout(() => rej(new Error('db ping timeout')), 3000))]); return true; } catch { return false; } },
    };
  }
  const path = cfg.databaseUrl === ':memory:' ? ':memory:' : cfg.databaseUrl.replace(/^file:/, '');
  if (path !== ':memory:') mkdirSync(dirname(resolve(path)), { recursive: true });
  const sqlite = new Database(path);
  sqlite.pragma('journal_mode = WAL'); sqlite.pragma('foreign_keys = ON');
  const db = drizzleSqlite(sqlite);
  migrateSqlite(db, { migrationsFolder: cfg.migrationsFolder });
  return {
    db, dialect, schema: sqliteSchema,
    close: async () => { sqlite.close(); },
    ping: async () => { try { sqlite.prepare('SELECT 1').get(); return true; } catch { return false; } },
  };
}
