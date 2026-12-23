// Measured load test (no fabricated numbers): HTTP throughput/latency +
// concurrent Socket.IO connection establishment against a running server.
// Usage: node scripts/loadtest.mjs [baseUrl] [seconds] [concurrency]
import { io as ioClient } from 'socket.io-client';

const BASE = process.argv[2] || 'http://127.0.0.1:3001';
const SECONDS = Number(process.argv[3] || 10);
const CONC = Number(process.argv[4] || 50);
const SOCKET_CLIENTS = Number(process.argv[5] || 300);

async function devLogin() {
  const r = await fetch(`${BASE}/api/auth/dev`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ telegramId: 99001, username: 'loadtester', firstName: 'Load' }) });
  const j = await r.json();
  return j.token;
}
const pct = (arr, p) => { if (!arr.length) return 0; const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]; };

async function httpPhase(name, path, token, concurrency, seconds) {
  const lat = []; let ok = 0, err = 0; const end = Date.now() + seconds * 1000;
  async function worker() {
    while (Date.now() < end) {
      const t0 = performance.now();
      try { const r = await fetch(`${BASE}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} }); await r.arrayBuffer(); if (r.ok) ok++; else err++; }
      catch { err++; }
      lat.push(performance.now() - t0);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  const total = ok + err;
  return { phase: name, path, concurrency, seconds, requests: total, ok, errors: err, rps: Math.round(total / seconds), p50ms: Math.round(pct(lat, 50)), p95ms: Math.round(pct(lat, 95)), p99ms: Math.round(pct(lat, 99)) };
}

async function socketPhase(token, clients) {
  const t0 = Date.now();
  const socks = [];
  let connected = 0;
  await Promise.all(Array.from({ length: clients }, () => new Promise((res) => {
    const s = ioClient(BASE, { auth: { token }, transports: ['websocket'], reconnection: false });
    socks.push(s);
    s.on('connect', () => { connected++; res(); });
    s.on('connect_error', () => res());
    setTimeout(() => res(), 15000);
  })));
  const ms = Date.now() - t0;
  socks.forEach((s) => s.disconnect());
  return { phase: 'socket-connect', clients, connected, failed: clients - connected, ms, clientsPerSec: Math.round((connected / ms) * 1000) };
}

const token = process.env.LOADTEST_TOKEN || (await devLogin());
const results = [];
results.push(await httpPhase('health (no DB)', '/api/health', null, CONC, SECONDS));
results.push(await httpPhase('conversations (DB)', '/api/conversations', token, Math.max(1, Math.round(CONC / 2)), SECONDS));
results.push(await socketPhase(token, SOCKET_CLIENTS));
console.log(JSON.stringify(results, null, 2));
