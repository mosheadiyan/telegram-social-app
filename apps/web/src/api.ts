/** API origin. Empty = same-origin (local Vite proxy). Set VITE_API_URL at build time on Render. */
export const API_BASE = ((import.meta as any).env?.VITE_API_URL || '').replace(/\/$/, '');
const TOKEN_KEY = 'tg_social_token';
export const getToken = () => localStorage.getItem(TOKEN_KEY) || '';
export const setToken = (t: string) => t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY);

export async function api<T = any>(path: string, opts: RequestInit & { json?: any } = {}): Promise<T> {
  const headers: Record<string, string> = { ...(opts.headers as any || {}) };
  const token = getToken(); if (token) headers.Authorization = `Bearer ${token}`;
  let body = opts.body;
  if (opts.json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(opts.json); }
  const res = await fetch(`${API_BASE}${path}`, { ...opts, headers, body });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e: any = new Error(data.error || `HTTP ${res.status}`); e.status = res.status; e.code = data.code; throw e; }
  return data as T;
}
export async function uploadFile(file: File): Promise<any> {
  const fd = new FormData(); fd.append('file', file);
  const token = getToken();
  const res = await fetch(`${API_BASE}/api/uploads`, { method: 'POST', headers: token ? { Authorization: `Bearer ${token}` } : {}, body: fd });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Upload failed');
  return data;
}
declare global { interface Window { Telegram?: any } }
export function telegramInitData(): string { return window.Telegram?.WebApp?.initData || ''; }
export function initTelegram() { try { const w = window.Telegram?.WebApp; if (w) { w.ready(); w.expand(); } } catch {} }
