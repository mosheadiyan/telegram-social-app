import { loadConfig, createDb, validateEnv } from './config.js';
const cfg = loadConfig(); validateEnv(cfg);
const h = await createDb(cfg);
console.log(`Migrations applied (${h.dialect}) to`, cfg.databaseUrl.replace(/:[^:@/]+@/, ':***@'));
await h.close();
