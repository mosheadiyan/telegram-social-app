import { createApp } from './app.js';
const { app, cfg } = await createApp();
await app.listen({ port: cfg.port, host: '0.0.0.0' });
console.log(`API listening on port ${cfg.port} env=${cfg.appEnv} bot=${cfg.botToken ? 'configured' : 'NOT configured'}`);

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return; shuttingDown = true;
  console.log(`${signal} received, shutting down…`);
  const force = setTimeout(() => process.exit(1), 10000); force.unref?.();
  try { await app.close(); } catch {}
  clearTimeout(force);
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
