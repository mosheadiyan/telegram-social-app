import { useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import { api, uploadFile, getToken, setToken, telegramInitData, initTelegram, API_BASE } from './api.js';
import { tr, type Lang } from './i18n.js';

const initials = (u: any) => (u?.displayName || u?.username || u?.firstName || '?').slice(0, 2).toUpperCase();
/** Local media is private: append the session token so <img>/<audio> can authenticate.
 *  S3 presigned URLs already carry their own signature and are used as-is. */
export const mediaUrl = (url: string) => (url?.startsWith('/uploads/') ? `${API_BASE}${url}?token=${encodeURIComponent(getToken())}` : url);
const fmt = (d: any) => d ? new Date(d).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
const Av = ({ u, size = 46 }: any) => (<div className="avatar" style={{ width: size, height: size }}>{u?.photoUrl ? <img src={u.photoUrl} alt="" /> : initials(u)}{u && <span className={`dot ${u.isOnline ? 'on' : ''}`} style={{ position: 'absolute', marginLeft: size - 14, marginTop: size - 14 }} />}</div>);
function UserRow({ u, right }: any) { return (<div className="row grow" style={{ minWidth: 0 }}><div style={{ position: 'relative' }}><Av u={u} /></div><div className="grow" style={{ minWidth: 0 }}><div style={{ fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{u.displayName || u.username} {u.isOnline && <span className="chip" style={{ color: 'var(--ok)' }}>● online</span>}</div><div className="muted">@{u.username || '—'}{u.bio ? ` · ${u.bio}` : ''}</div></div>{right}</div>); }

export default function App() {
  const [user, setUser] = useState<any>(null);
  const [licensed, setLicensed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toast, setToast] = useState<{ msg: string; err?: boolean } | null>(null);
  const [lang, setLang] = useState<Lang>((localStorage.getItem('tg_lang') as Lang) || 'en');
  const [dark, setDark] = useState(localStorage.getItem('tg_theme') !== 'light');
  const [tab, setTab] = useState<'chats' | 'groups' | 'channels' | 'discover' | 'profile' | 'admin'>('chats');
  const [licenseKey, setLicenseKey] = useState('');
  const [busy, setBusy] = useState(false);
  const socketRef = useRef<Socket | null>(null);
  const T = tr(lang);
  const notify = (msg: string, err = false) => { setToast({ msg, err }); setTimeout(() => setToast(null), 3500); };

  useEffect(() => { document.body.classList.toggle('light', !dark); localStorage.setItem('tg_theme', dark ? 'dark' : 'light'); }, [dark]);
  useEffect(() => { localStorage.setItem('tg_lang', lang); }, [lang]);

  async function boot() {
    initTelegram(); setLoading(true); setError('');
    try {
      const initData = telegramInitData();
      if (initData) { const r = await api('/api/auth/telegram', { method: 'POST', json: { initData } }); setToken(r.token); setUser(r.user); setLicensed(r.licensed); }
      else if (getToken()) { const r = await api('/api/me'); setUser(r.user); setLicensed(r.licensed); if (r.user?.language) setLang(r.user.language); }
    } catch (e: any) {
      if (e.status === 401) setError('Telegram sign-in failed. Please close and reopen the Mini App from the bot chat.');
      else if (e.status === 503) setError(e.message || 'Sign-in is not configured on the server yet.');
      else if (e.status >= 500) setError('The server had a temporary error. Please reopen the Mini App in a minute.');
      else setError(e.message || 'Sign-in failed. Please reopen the Mini App from the bot chat.');
    }
    setLoading(false);
  }
  useEffect(() => { boot(); }, []);
  useEffect(() => {
    if (!user || !licensed) return;
    const s = io(API_BASE || '/', { auth: { token: getToken() }, transports: ['websocket'] });
    socketRef.current = s;
    s.on('notification', (n: any) => notify(`🔔 ${n.title}`));
    return () => { s.disconnect(); };
  }, [user?.id, licensed]);

  async function devLogin() { setBusy(true); try { const r = await api('/api/auth/dev', { method: 'POST', json: { telegramId: 1000001, username: 'dev_user', firstName: 'Dev' } }); setToken(r.token); setUser(r.user); setLicensed(r.licensed); } catch (e: any) { notify(e.message, true); } setBusy(false); }
  async function activate() { setBusy(true); try { await api('/api/licenses/activate', { method: 'POST', json: { key: licenseKey } }); setLicensed(true); notify('✅ License activated — welcome! All features are free forever.'); } catch (e: any) { notify(e.message, true); } setBusy(false); }
  function logout() { setToken(''); setUser(null); setLicensed(false); }

  if (loading) return <div className="screen" style={{ textAlign: 'center', paddingTop: 120 }}><div className="spin" /><p className="muted">Loading…</p></div>;

  if (!user) return (
    <div className="screen">
      {toast && <div className={`toast ${toast.err ? 'err' : ''}`}>{toast.msg}</div>}
      <div className="hero" style={{ marginTop: 24 }}>
        <div className="logo">💬</div>
        <h1 style={{ margin: '8px 0' }}>{T('welcome')}</h1>
        <p className="muted" style={{ maxWidth: 520, margin: '0 auto 18px' }}>Private chats, groups and channels — completely free after a one-time license activation. No subscriptions, no paywalls.</p>
        {error && <p style={{ color: 'var(--danger)' }}>{error}</p>}
        <p className="muted small">Open this Mini App from your Telegram bot to sign in automatically with Telegram.</p>
        <div style={{ marginTop: 18 }}><button className="btn gold" onClick={devLogin} disabled={busy}>{busy ? '…' : T('devLogin')}</button></div>
        <p className="muted small" style={{ marginTop: 10 }}>Development login only — disabled in production. In Telegram, sign-in is automatic and secure.</p>
      </div>
      <div className="grid cols3" style={{ marginTop: 16 }}>
        {[['💬', 'Private Chat', 'Text, photo, video & voice with replies, reactions and read receipts.'], ['👥', 'Groups', 'Public & private groups with roles, invites, pins and moderation.'], ['📢', 'Channels', 'Public & private channels with admin posts, reactions and views.']].map(([i, t2, d]) => (<div key={t2} className="card" style={{ textAlign: 'center' }}><div style={{ fontSize: 30 }}>{i}</div><b>{t2}</b><p className="muted small">{d}</p></div>))}
      </div>
      <LangTheme lang={lang} setLang={setLang} dark={dark} setDark={setDark} T={T} />
    </div>
  );

  if (!licensed && !['admin', 'superadmin'].includes(user.role)) return (
    <div className="screen">
      {toast && <div className={`toast ${toast.err ? 'err' : ''}`}>{toast.msg}</div>}
      <div className="hero" style={{ marginTop: 30 }}>
        <div className="logo">🔑</div>
        <h1>{T('activateTitle')}</h1>
        <p className="muted" style={{ maxWidth: 520, margin: '0 auto 16px' }}>{T('activateSub')}</p>
        <div style={{ maxWidth: 380, margin: '0 auto', display: 'grid', gap: 10 }}>
          <input value={licenseKey} onChange={(e) => setLicenseKey(e.target.value)} placeholder={T('keyPlaceholder')} style={{ textAlign: 'center', letterSpacing: 1, textTransform: 'uppercase' }} onKeyDown={(e) => e.key === 'Enter' && activate()} />
          <button className="btn gold" onClick={activate} disabled={busy || licenseKey.length < 8}>{busy ? '…' : `🔓 ${T('activate')}`}</button>
        </div>
        <p className="muted small" style={{ marginTop: 14 }}>Signed in as @{user.username} · One key activates one Telegram account, once.</p>
        <button className="btn ghost sm" onClick={logout}>{T('logout')}</button>
      </div>
    </div>
  );

  return (
    <div>
      {toast && <div className={`toast ${toast.err ? 'err' : ''}`}>{toast.msg}</div>}
      <div className="screen">
        <header className="row" style={{ marginBottom: 14 }}>
          <div className="row grow"><Av u={user} size={38} /><div><div style={{ fontWeight: 800 }}>Telegram Social</div><div className="muted small">@{user.username} · <span style={{ color: 'var(--gold)' }}>✨ Free forever</span></div></div></div>
          <button className="btn ghost sm" onClick={() => setDark(!dark)}>{dark ? '☀️' : '🌙'}</button>
          <select value={lang} onChange={(e) => setLang(e.target.value as Lang)} style={{ width: 'auto', padding: '7px 9px' }}><option value="en">EN</option><option value="my">မြန်မာ</option></select>
        </header>
        {tab === 'chats' && <Chats notify={notify} T={T} socketRef={socketRef} setTab={setTab} currentUser={user} />}
        {tab === 'groups' && <Groups notify={notify} T={T} currentUser={user} socketRef={socketRef} />}
        {tab === 'channels' && <Channels notify={notify} T={T} currentUser={user} />}
        {tab === 'discover' && <Discover notify={notify} T={T} currentUser={user} goChat={() => setTab('chats')} />}
        {tab === 'profile' && <Profile user={user} setUser={setUser} notify={notify} T={T} lang={lang} setLang={setLang} dark={dark} setDark={setDark} logout={logout} licensed={licensed} onLicensed={() => api('/api/me').then((r: any) => { setUser(r.user); setLicensed(r.licensed); }).catch(() => {})} />}
        {tab === 'admin' && ['admin', 'superadmin', 'moderator'].includes(user.role) && <Admin notify={notify} T={T} user={user} />}
      </div>
      <nav className="bottom">
        {([['chats', '💬', T('chats')], ['groups', '👥', T('groups')], ['channels', '📢', T('channels')], ['discover', '🧭', T('discover')], ['profile', '👤', T('profile')]] as const).map(([k, ic, label]) => (<button key={k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}><span className="ic">{ic}</span>{label}</button>))}
        {['admin', 'superadmin', 'moderator'].includes(user.role) && <button className={tab === 'admin' ? 'active' : ''} onClick={() => setTab('admin')}><span className="ic">🛡️</span>{T('admin')}</button>}
      </nav>
    </div>
  );
}
function LangTheme({ lang, setLang, dark, setDark, T }: any) { return (<div className="row" style={{ justifyContent: 'center', marginTop: 16, gap: 8 }}><button className="btn ghost sm" onClick={() => setDark(!dark)}>{dark ? `☀️ ${T('light')}` : `🌙 ${T('dark')}`}</button><button className={`btn sm ${lang === 'en' ? '' : 'ghost'}`} onClick={() => setLang('en')}>English</button><button className={`btn sm ${lang === 'my' ? '' : 'ghost'}`} onClick={() => setLang('my')}>မြန်မာ</button></div>); }

// ---------- shared message view ----------
function MessageList({ items, me, onReact, onReply, onEditDel, onPin }: any) {
  return (<div className="messages">{items.map((m: any) => (
    <div key={m.id} className={`bubble ${m.senderId === me ? 'mine' : ''}`}>
      {m.pinned ? <div className="small" style={{ color: 'var(--gold)' }}>📌 Pinned</div> : null}
      {m.replyTo && <div className="small" style={{ borderLeft: '3px solid var(--gold)', paddingLeft: 8, opacity: 0.85, marginBottom: 4 }}>↩ {m.replyTo.body?.slice(0, 80)}</div>}
      {m.sender && m.senderId !== me && <div className="small" style={{ fontWeight: 700, marginBottom: 2 }}>{m.sender.displayName}</div>}
      {m.body && <div>{m.body}</div>}
      {(m.attachments || []).map((a: any) => (<div key={a.id}>{a.kind === 'photo' ? <img className="attach" src={mediaUrl(a.url)} alt="" /> : a.kind === 'video' ? <video className="attach" src={mediaUrl(a.url)} controls /> : a.kind === 'voice' ? <audio src={mediaUrl(a.url)} controls /> : <a href={mediaUrl(a.url)} target="_blank" rel="noreferrer">📎 {a.fileName}</a>}</div>))}
      <div className="reacts">{[...new Set(m.reactions || [])].map((e: any) => <button key={e} onClick={() => onReact(m, e)}>{e} {(m.reactions || []).filter((x: any) => x === e).length}</button>)}
        <button onClick={() => onReact(m, '❤️')}>➕</button></div>
      <div className="meta" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}><span>{fmt(m.createdAt)}{m.editedAt ? ' · edited' : ''}</span>
        <button style={{ background: 'none', border: 'none', color: 'inherit', padding: 0 }} onClick={() => onReply(m)}>↩ Reply</button>
        {onPin && <button style={{ background: 'none', border: 'none', color: 'inherit', padding: 0 }} onClick={() => onPin(m)}>📌 Pin</button>}
        {m.senderId === me && <><button style={{ background: 'none', border: 'none', color: 'inherit', padding: 0 }} onClick={() => onEditDel(m, 'edit')}>Edit</button><button style={{ background: 'none', border: 'none', color: 'var(--danger)', padding: 0 }} onClick={() => onEditDel(m, 'delete')}>Delete</button></>}
      </div>
    </div>))}</div>);
}
async function sendReaction(messageId: string, emoji: string, notify: any, reload: any) { try { await api(`/api/messages/${messageId}/reactions`, { method: 'POST', json: { emoji } }); reload(); } catch (e: any) { notify(e.message, true); } }

// ---------- Chats ----------
function Chats({ notify, T, socketRef, currentUser }: any) {
  const [list, setList] = useState<any[]>([]); const [open, setOpen] = useState<any>(null); const [msgs, setMsgs] = useState<any[]>([]);
  const [text, setText] = useState(''); const [replyTo, setReplyTo] = useState<any>(null); const [typingUser, setTypingUser] = useState(''); const [showNew, setShowNew] = useState(false);
  const load = async () => { try { setList(await api('/api/conversations')); } catch (e: any) { notify(e.message, true); } };
  useEffect(() => { load(); const iv = setInterval(load, 8000); return () => clearInterval(iv); }, []);
  const loadMsgs = async (id: string) => { const r = await api(`/api/conversations/${id}/messages?limit=50`); setMsgs(r.items || []); await api(`/api/conversations/${id}/read`, { method: 'POST', json: {} }).catch(() => {}); };
  useEffect(() => { if (open) loadMsgs(open.id); }, [open?.id]);
  useEffect(() => {
    const s = socketRef.current; if (!s) return;
    const h1 = (m: any) => { if (open && m.conversationId === open.id) { setMsgs((p) => [...p.filter((x) => x.id !== m.id), m]); loadMsgs(open.id); } load(); };
    const h2 = (m: any) => { if (open && m.conversationId === open.id) loadMsgs(open.id); };
    const h3 = (t: any) => { if (open && t.conversationId === open.id) { setTypingUser('typing…'); setTimeout(() => setTypingUser(''), 1500); } };
    s.on('message', h1); s.on('message:update', h2); s.on('typing', h3);
    return () => { s.off('message', h1); s.off('message:update', h2); s.off('typing', h3); };
  }, [open?.id]);
  async function send(attachmentIds?: string[]) {
    if (!text.trim() && !attachmentIds?.length) return;
    try { const body = text; setText(''); const s = socketRef.current; if (s) s.emit('message:send', { conversationId: open.id, body, replyToId: replyTo?.id, attachmentIds }, (r: any) => { if (r?.ok) setMsgs((p) => [...p, r.message]); else notify(r?.error || 'Send failed', true); }); else { await api(`/api/conversations/${open.id}/messages`, { method: 'POST', json: { body, replyToId: replyTo?.id, attachmentIds } }); loadMsgs(open.id); } setReplyTo(null); load();
    } catch (e: any) { notify(e.message, true); }
  }
  async function onFile(e: any) { const f = e.target.files?.[0]; if (!f) return; try { const a = await uploadFile(f); notify('📎 Attachment ready — sending'); send([a.id]); } catch (err: any) { notify(err.message, true); } e.target.value = ''; }
  async function editDel(m: any, kind: string) { if (kind === 'edit') { const b = prompt('Edit message', m.body); if (b === null) return; try { await api(`/api/messages/${m.id}`, { method: 'PATCH', json: { body: b } }); loadMsgs(open.id); } catch (e: any) { notify(e.message, true); } } else if (confirm('Delete this message?')) { try { await api(`/api/messages/${m.id}`, { method: 'DELETE' }); loadMsgs(open.id); } catch (e: any) { notify(e.message, true); } } }
  if (open) return (
    <div className="chat-screen">
      <div className="chat-head"><button className="btn ghost sm" onClick={() => { setOpen(null); load(); }}>←</button><Av u={open.other} size={40} /><div className="grow"><div style={{ fontWeight: 800 }}>{open.other?.displayName}</div><div className="muted small">{typingUser || (open.other?.isOnline ? T('online') : `${T('offline')} ${fmt(open.other?.lastSeenAt)}`)} {open.muted ? '· muted 🔇' : ''}</div></div>
        <button className="btn ghost sm" onClick={async () => { try { const r = await api(`/api/conversations/${open.id}/mute`, { method: 'POST', json: {} }); notify(r.muted ? 'Muted' : 'Unmuted'); load(); } catch (e: any) { notify(e.message, true); } }}>🔇</button>
        <button className="btn danger sm" onClick={async () => { if (!confirm('Block this user?')) return; try { await api(`/api/users/${open.other.id}/block`, { method: 'POST', json: {} }); notify('Blocked'); setOpen(null); } catch (e: any) { notify(e.message, true); } }}>{T('block')}</button>
        <button className="btn ghost sm" onClick={async () => { const reason = prompt('Report reason'); if (!reason) return; try { await api('/api/reports', { method: 'POST', json: { targetType: 'user', targetId: open.other.id, reason } }); notify('Reported. Thank you.'); } catch (e: any) { notify(e.message, true); } }}>🚩</button>
      </div>
      {replyTo && <div className="row" style={{ padding: '8px 14px', background: 'var(--card2)' }}><span className="grow small">↩ {replyTo.body?.slice(0, 90)}</span><button className="btn ghost sm" onClick={() => setReplyTo(null)}>✕</button></div>}
      <div style={{ flex: 1, overflow: 'hidden', display: 'flex' }}><MessageList items={msgs} me={currentUser.id} onReply={setReplyTo} onEditDel={editDel} onReact={(m: any, e2: string) => sendReaction(m.id, e2, notify, () => loadMsgs(open.id))} /></div>
      <div className="composer"><label className="btn ghost sm" style={{ margin: 0, cursor: 'pointer' }}>📎<input type="file" hidden accept="image/*,video/*,audio/*" onChange={onFile} /></label>
        <input className="grow" value={text} placeholder={T('typeMessage')} onChange={(e) => { setText(e.target.value); socketRef.current?.emit('typing', { conversationId: open.id }); }} onKeyDown={(e) => e.key === 'Enter' && send()} />
        <button className="btn" onClick={() => send()}>{T('send')}</button></div>
    </div>);
  return (<div>
    <div className="row" style={{ marginBottom: 12 }}><h2 className="grow" style={{ margin: 0 }}>{T('chats')}</h2><button className="btn gold sm" onClick={() => setShowNew(true)}>＋ {T('newChat')}</button></div>
    {list.length === 0 ? <div className="card" style={{ textAlign: 'center' }}><div style={{ fontSize: 36 }}>💬</div><p className="muted">No conversations yet.<br />Tap “New chat” and pick a user from Discover.</p></div>
      : list.map((c) => (<div key={c.id} className="list-item card" style={{ marginBottom: 8 }} onClick={() => setOpen(c)}><UserRow u={c.other} right={<div style={{ textAlign: 'right' }}>{c.unread > 0 && <span className="badge">{c.unread}</span>}<div className="muted small">{c.lastMessage ? fmt(c.lastMessage.createdAt) : ''}</div></div>} /><div className="muted small" style={{ marginLeft: 58, marginTop: -6 }}>{c.lastMessage?.body?.slice(0, 70) || 'Say hello 👋'}</div></div>))}
    {showNew && <NewChatModal close={() => setShowNew(false)} notify={notify} onPicked={async (uid: string) => { setShowNew(false); try { const c = await api('/api/conversations', { method: 'POST', json: { userId: uid } }); await load(); const found = (await api('/api/conversations')).find((x: any) => x.id === c.id); setOpen(found || { id: c.id, other: c.other }); } catch (e: any) { notify(e.message, true); } }} />}
  </div>);
}
function NewChatModal({ close, onPicked, notify }: any) {
  const [q, setQ] = useState(''); const [users, setUsers] = useState<any[]>([]);
  useEffect(() => { api(`/api/discover?q=${encodeURIComponent(q)}&type=users`).then((r) => setUsers(r.users || [])).catch((e) => notify(e.message, true)); }, [q]);
  return (<div className="modal-bg" onClick={close}><div className="modal" onClick={(e) => e.stopPropagation()}><h3>New chat</h3><input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search username…" style={{ marginBottom: 10 }} />
    {users.map((u: any) => <div key={u.id} className="list-item" onClick={() => onPicked(u.id)}><UserRow u={u} /></div>)}
    {users.length === 0 && <p className="muted">No users found. Ask a friend to open the Mini App first, or use Discover.</p>}<button className="btn ghost" onClick={close} style={{ marginTop: 10 }}>Close</button></div></div>);
}

// ---------- Groups ----------
function Groups({ notify, T, currentUser, socketRef }: any) {
  const [list, setList] = useState<any[]>([]); const [open, setOpen] = useState<any>(null); const [msgs, setMsgs] = useState<any[]>([]); const [members, setMembers] = useState<any[]>([]);
  const [text, setText] = useState(''); const [replyTo, setReplyTo] = useState<any>(null); const [showCreate, setShowCreate] = useState(false); const [form, setForm] = useState({ name: '', description: '', isPublic: true, maxMembers: 200 });
  const [inviteCode, setInviteCode] = useState(''); const [requests, setRequests] = useState<any[]>([]); const [invites, setInvites] = useState<any[]>([]);
  const load = async () => { try { setList(await api('/api/groups')); } catch (e: any) { notify(e.message, true); } };
  useEffect(() => { load(); const iv = setInterval(load, 10000); return () => clearInterval(iv); }, []);
  const loadMsgs = async (id: string) => { const r = await api(`/api/groups/${id}/messages?limit=50`); setMsgs(r.items || []); await api(`/api/groups/${id}/read`, { method: 'POST', json: {} }).catch(() => {}); };
  const loadMembers = async (id: string) => { try { setMembers(await api(`/api/groups/${id}/members`)); } catch {} try { setRequests(await api(`/api/groups/${id}/join-requests`)); } catch { setRequests([]); } try { setInvites(await api(`/api/groups/${id}/invites`)); } catch { setInvites([]); } };
  useEffect(() => { if (open) { loadMsgs(open.id); loadMembers(open.id); } }, [open?.id]);
  useEffect(() => { const s = socketRef.current; if (!s) return; const h = (m: any) => { if (open && m.groupId === open.id) loadMsgs(open.id); }; const h2 = () => { if (open) loadMembers(open.id); }; s.on('message', h); s.on('group:members', h2); return () => { s.off('message', h); s.off('group:members', h2); }; }, [open?.id]);
  async function send(att?: string[]) { if (!text.trim() && !att?.length) return; try { await api(`/api/groups/${open.id}/messages`, { method: 'POST', json: { body: text, replyToId: replyTo?.id, attachmentIds: att } }); setText(''); setReplyTo(null); loadMsgs(open.id); } catch (e: any) { notify(e.message, true); } }
  async function onFile(e: any) { const f = e.target.files?.[0]; if (!f) return; try { const a = await uploadFile(f); send([a.id]); } catch (err: any) { notify(err.message, true); } e.target.value = ''; }
  async function create() { try { const g = await api('/api/groups', { method: 'POST', json: form }); notify('Group created ✅'); setShowCreate(false); load(); setOpen(g); } catch (e: any) { notify(e.message, true); } }
  if (open) { const isAdmin = ['owner', 'admin'].includes(open.myRole || ''); return (
    <div className="chat-screen"><div className="chat-head"><button className="btn ghost sm" onClick={() => { setOpen(null); load(); }}>←</button><div className="avatar">{open.name.slice(0, 2).toUpperCase()}</div><div className="grow"><b>{open.name} {open.isPublic ? '' : '🔒'}</b><div className="muted small">{open.memberCount || members.length} members · {T('members')}</div></div>
      <button className="btn ghost sm" onClick={async () => { try { await api(`/api/groups/${open.id}/mute-me`, { method: 'POST', json: {} }); notify('Notification mute toggled'); } catch (e: any) { notify(e.message, true); } }}>🔇</button>
      <button className="btn danger sm" onClick={async () => { if (!confirm('Leave group?')) return; await api(`/api/groups/${open.id}/leave`, { method: 'POST', json: {} }); setOpen(null); load(); }}>{T('leave')}</button></div>
      <div className="card" style={{ margin: 10, marginBottom: 0 }}><b>{open.name}</b><p className="muted small">{open.description || 'No description'} · Owner: @{open.owner?.username} · Max {open.maxMembers}</p>
        {isAdmin && <div className="row" style={{ flexWrap: 'wrap' }}><button className="btn sm" onClick={async () => { try { const inv = await api(`/api/groups/${open.id}/invites`, { method: 'POST', json: {} }); notify(`Invite code: ${inv.code}`); loadMembers(open.id); } catch (e: any) { notify(e.message, true); } }}>🔗 {T('invite')}</button>
          <input style={{ width: 200 }} placeholder="Join code" value={inviteCode} onChange={(e) => setInviteCode(e.target.value)} /></div>}
        {invites.map((i: any) => <div key={i.id} className="row small"><code className="grow">{i.code}</code>{i.revoked ? <span className="muted">revoked</span> : <button className="btn danger sm" onClick={async () => { await api(`/api/groups/${open.id}/invites/${i.id}`, { method: 'DELETE' }); loadMembers(open.id); }}>Revoke</button>}</div>)}
        {requests.length > 0 && <div><b className="small">Join requests</b>{requests.map((r: any) => <div key={r.id} className="row small"><span className="grow">@{r.user?.username}</span><button className="btn sm" onClick={async () => { await api(`/api/groups/${open.id}/join-requests/${r.id}`, { method: 'PATCH', json: { action: 'approve' } }); loadMembers(open.id); load(); }}>Approve</button><button className="btn danger sm" onClick={async () => { await api(`/api/groups/${open.id}/join-requests/${r.id}`, { method: 'PATCH', json: { action: 'reject' } }); loadMembers(open.id); }}>Reject</button></div>)}</div>}
        <details><summary className="small" style={{ cursor: 'pointer', marginTop: 6 }}>{T('members')} ({members.length})</summary>{members.map((m: any) => <div key={m.id} className="row small" style={{ padding: '5px 0' }}><span className="grow">@{m.user.username} · <b>{m.role}</b>{m.banned ? ' · banned' : ''}</span>{isAdmin && m.user.id !== currentUser.id && m.role !== 'owner' && <><button className="btn ghost sm" onClick={async () => { await api(`/api/groups/${open.id}/members/${m.user.id}/promote`, { method: 'POST', json: {} }); loadMembers(open.id); }}>Promote</button><button className="btn ghost sm" onClick={async () => { await api(`/api/groups/${open.id}/members/${m.user.id}/kick`, { method: 'POST', json: {} }); loadMembers(open.id); }}>Kick</button><button className="btn danger sm" onClick={async () => { await api(`/api/groups/${open.id}/members/${m.user.id}/ban`, { method: 'POST', json: {} }); loadMembers(open.id); }}>Ban</button></>}</div>)}</details>
      </div>
      {replyTo && <div className="row" style={{ padding: '8px 14px', background: 'var(--card2)' }}><span className="grow small">↩ {replyTo.body?.slice(0, 90)}</span><button className="btn ghost sm" onClick={() => setReplyTo(null)}>✕</button></div>}
      <div style={{ flex: 1, overflow: 'hidden', display: 'flex' }}><MessageList items={msgs} me={currentUser.id} onReply={setReplyTo} onPin={async (m: any) => { try { await api(`/api/groups/${open.id}/pin/${m.id}`, { method: 'POST', json: {} }); loadMsgs(open.id); } catch (e: any) { notify(e.message, true); } }} onEditDel={async (m: any, k: string) => { if (k === 'edit') { const b = prompt('Edit', m.body); if (b === null) return; await api(`/api/messages/${m.id}`, { method: 'PATCH', json: { body: b } }); } else if (confirm('Delete?')) await api(`/api/messages/${m.id}`, { method: 'DELETE' }); loadMsgs(open.id); }} onReact={(m: any, e2: string) => sendReaction(m.id, e2, notify, () => loadMsgs(open.id))} /></div>
      <div className="composer"><label className="btn ghost sm" style={{ margin: 0 }}>📎<input type="file" hidden accept="image/*,video/*,audio/*" onChange={onFile} /></label><input className="grow" value={text} placeholder={T('typeMessage')} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && send()} /><button className="btn" onClick={() => send()}>{T('send')}</button></div>
    </div>); }
  return (<div><div className="row" style={{ marginBottom: 12 }}><h2 className="grow" style={{ margin: 0 }}>{T('groups')}</h2><button className="btn gold sm" onClick={() => setShowCreate(true)}>＋ {T('createGroup')}</button></div>
    {list.length === 0 ? <div className="card" style={{ textAlign: 'center' }}>👥<p className="muted">No groups yet. Create one or join via Discover.</p></div> : list.map((g) => (<div key={g.id} className="list-item card" style={{ marginBottom: 8 }} onClick={() => setOpen(g)}><div className="avatar">{g.name.slice(0, 2).toUpperCase()}</div><div className="grow"><b>{g.name} {g.isPublic ? '' : '🔒'}</b><div className="muted small">{g.memberCount} members · {g.lastMessage?.body?.slice(0, 50) || g.description || ''}</div></div>{g.unread > 0 && <span className="badge">{g.unread}</span>}<span className="chip">{g.myRole}</span></div>))}
    {showCreate && <div className="modal-bg" onClick={() => setShowCreate(false)}><div className="modal" onClick={(e) => e.stopPropagation()}><h3>{T('createGroup')}</h3><label>Name</label><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /><label>Description</label><input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /><label>Members limit</label><input type="number" value={form.maxMembers} onChange={(e) => setForm({ ...form, maxMembers: Number(e.target.value) })} /><label><input type="checkbox" style={{ width: 'auto' }} checked={form.isPublic} onChange={(e) => setForm({ ...form, isPublic: e.target.checked })} /> Public group</label><div className="row" style={{ marginTop: 12 }}><button className="btn" onClick={create} disabled={!form.name}>Create</button><button className="btn ghost" onClick={() => setShowCreate(false)}>Cancel</button></div></div></div>}
  </div>);
}

// ---------- Channels ----------
function Channels({ notify, T, currentUser }: any) {
  const [list, setList] = useState<any[]>([]); const [open, setOpen] = useState<any>(null); const [posts, setPosts] = useState<any[]>([]); const [text, setText] = useState(''); const [showCreate, setShowCreate] = useState(false); const [form, setForm] = useState({ name: '', description: '', isPublic: true }); const [pendingAtt, setPendingAtt] = useState<string[]>([]);
  const load = async () => { try { setList(await api('/api/channels')); } catch (e: any) { notify(e.message, true); } };
  useEffect(() => { load(); }, []);
  const loadPosts = async (id: string) => { const r = await api(`/api/channels/${id}/posts?limit=50`); setPosts(r.items || []); };
  useEffect(() => { if (open) loadPosts(open.id); }, [open?.id]);
  async function publish() { try { await api(`/api/channels/${open.id}/posts`, { method: 'POST', json: { body: text, attachmentIds: pendingAtt } }); setText(''); setPendingAtt([]); loadPosts(open.id); notify('Published 📢'); } catch (e: any) { notify(e.message, true); } }
  if (open) { const canPost = ['owner', 'admin'].includes(open.myRole || ''); return (
    <div className="screen" style={{ paddingTop: 8 }}><button className="btn ghost sm" onClick={() => { setOpen(null); load(); }}>← Back</button>
      <div className="card" style={{ marginTop: 10 }}><div className="row"><div className="avatar">📢</div><div className="grow"><b>{open.name} {open.isPublic ? '' : '🔒'}</b><div className="muted small">{open.subscriberCount} subscribers · {open.description}</div></div>
        {open.isMember ? <button className="btn danger sm" onClick={async () => { await api(`/api/channels/${open.id}/unsubscribe`, { method: 'POST', json: {} }); setOpen(null); load(); }}>{T('unsubscribe')}</button> : <button className="btn sm" onClick={async () => { await api(`/api/channels/${open.id}/subscribe`, { method: 'POST', json: {} }); load(); const c = await api(`/api/channels/${open.id}`); setOpen(c); }}>{T('subscribe')}</button>}</div>
        {canPost && <div className="row" style={{ marginTop: 10 }}><button className="btn gold sm" onClick={async () => { try { const inv = await api(`/api/channels/${open.id}/invites`, { method: 'POST', json: {} }); notify(`Invite code: ${inv.code}`); } catch (e: any) { notify(e.message, true); } }}>🔗 {T('invite')}</button></div>}
      </div>
      {canPost && <div className="card" style={{ marginTop: 10 }}><textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="Write a post…" /><div className="row" style={{ marginTop: 8 }}><label className="btn ghost sm" style={{ margin: 0 }}>📎<input type="file" hidden accept="image/*,video/*,audio/*" onChange={async (e: any) => { const f = e.target.files?.[0]; if (!f) return; try { const a = await uploadFile(f); setPendingAtt((p) => [...p, a.id]); notify('Attachment added'); } catch (err: any) { notify(err.message, true); } }} /></label><span className="muted small">{pendingAtt.length} attachment(s)</span><button className="btn" onClick={publish}>{T('publish')}</button></div></div>}
      <div className="grid" style={{ marginTop: 10 }}>{posts.map((p: any) => (<div key={p.id} className="card" onClick={async () => { await api(`/api/channels/${open.id}/posts/${p.id}/view`, { method: 'POST', json: {} }).catch(() => {}); }}>
        <div className="row small muted"><b style={{ color: 'var(--text)' }}>@{p.author?.username}</b><span>{fmt(p.createdAt)}</span>{p.pinned && <span style={{ color: 'var(--gold)' }}>📌 Pinned</span>}<span className="grow" /><span>👁 {p.views}</span></div>
        {p.body && <p style={{ whiteSpace: 'pre-wrap' }}>{p.body}</p>}
        {(p.attachments || []).map((a: any) => <div key={a.id}>{a.kind === 'photo' ? <img className="attach" src={mediaUrl(a.url)} alt="" /> : a.kind === 'video' ? <video className="attach" src={mediaUrl(a.url)} controls /> : a.kind === 'voice' ? <audio src={mediaUrl(a.url)} controls /> : <a href={mediaUrl(a.url)}>📎 {a.fileName}</a>}</div>)}
        <div className="reacts">{[...new Set(p.reactions || [])].map((e2: any) => <button key={e2} onClick={async (ev) => { ev.stopPropagation(); await api(`/api/channels/${open.id}/posts/${p.id}/reactions`, { method: 'POST', json: { emoji: e2 } }); loadPosts(open.id); }}>{e2} {(p.reactions || []).filter((x: any) => x === e2).length}</button>)}<button onClick={async (ev) => { ev.stopPropagation(); await api(`/api/channels/${open.id}/posts/${p.id}/reactions`, { method: 'POST', json: { emoji: '❤️' } }); loadPosts(open.id); }}>❤️</button>
          {canPost && <button onClick={async (ev) => { ev.stopPropagation(); await api(`/api/channels/${open.id}/posts/${p.id}/pin`, { method: 'POST', json: {} }); loadPosts(open.id); }}>📌</button>}</div>
      </div>))}{posts.length === 0 && <div className="card muted" style={{ textAlign: 'center' }}>No posts yet.</div>}</div>
    </div>); }
  return (<div><div className="row" style={{ marginBottom: 12 }}><h2 className="grow" style={{ margin: 0 }}>{T('channels')}</h2><button className="btn gold sm" onClick={() => setShowCreate(true)}>＋ {T('createChannel')}</button></div>
    {list.length === 0 ? <div className="card" style={{ textAlign: 'center' }}>📢<p className="muted">No channels yet. Create one or subscribe from Discover.</p></div> : list.map((c) => (<div key={c.id} className="list-item card" style={{ marginBottom: 8 }} onClick={() => setOpen(c)}><div className="avatar">📢</div><div className="grow"><b>{c.name} {c.isPublic ? '' : '🔒'}</b><div className="muted small">{c.subscriberCount} subscribers · {c.lastPost?.body?.slice(0, 60) || c.description || ''}</div></div><span className="chip">{c.myRole}</span></div>))}
    {showCreate && <div className="modal-bg" onClick={() => setShowCreate(false)}><div className="modal" onClick={(e) => e.stopPropagation()}><h3>{T('createChannel')}</h3><label>Name</label><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /><label>Description</label><input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /><label><input type="checkbox" style={{ width: 'auto' }} checked={form.isPublic} onChange={(e) => setForm({ ...form, isPublic: e.target.checked })} /> Public channel</label><div className="row" style={{ marginTop: 12 }}><button className="btn" disabled={!form.name} onClick={async () => { try { const c = await api('/api/channels', { method: 'POST', json: form }); notify('Channel created ✅'); setShowCreate(false); load(); setOpen(c); } catch (e: any) { notify(e.message, true); } }}>Create</button><button className="btn ghost" onClick={() => setShowCreate(false)}>Cancel</button></div></div></div>}
  </div>);
}

// ---------- Discover ----------
function Discover({ notify, T, currentUser, goChat }: any) {
  const [q, setQ] = useState(''); const [type, setType] = useState('all'); const [res, setRes] = useState<any>({ users: [], groups: [], channels: [] }); const [invite, setInvite] = useState('');
  const load = async () => { try { setRes(await api(`/api/discover?q=${encodeURIComponent(q)}&type=${type}`)); } catch (e: any) { notify(e.message, true); } };
  useEffect(() => { load(); }, [q, type]);
  async function dm(uid: string) { try { await api('/api/conversations', { method: 'POST', json: { userId: uid } }); notify('Chat opened 💬'); goChat(); } catch (e: any) { notify(e.message, true); } }
  return (<div><h2 style={{ marginTop: 0 }}>🧭 {T('discover')}</h2>
    <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={T('search')} style={{ marginBottom: 10 }} />
    <div className="row" style={{ marginBottom: 12, flexWrap: 'wrap' }}>{['all', 'users', 'groups', 'channels'].map((t2) => <button key={t2} className={`btn sm ${type === t2 ? '' : 'ghost'}`} onClick={() => setType(t2)}>{t2}</button>)}
      <span className="grow" /><input style={{ width: 190 }} placeholder="Invite code" value={invite} onChange={(e) => setInvite(e.target.value)} /><button className="btn gold sm" onClick={async () => { try { await api('/api/groups/join-by-invite', { method: 'POST', json: { code: invite } }); notify('Joined via invite 🎉'); } catch { try { await api('/api/channels/join-by-invite', { method: 'POST', json: { code: invite } }); notify('Subscribed via invite 🎉'); } catch (e2: any) { notify(e2.message, true); } } }}>Join by invite</button></div>
    {res.users?.length > 0 && <><h3>Users</h3>{res.users.map((u: any) => <div key={u.id} className="list-item card" style={{ marginBottom: 8 }}><UserRow u={u} right={<div className="row"><button className="btn sm" onClick={() => dm(u.id)}>{T('message')}</button><button className="btn danger sm" onClick={async () => { try { await api(`/api/users/${u.id}/block`, { method: 'POST', json: {} }); notify('Blocked'); load(); } catch (e: any) { notify(e.message, true); } }}>{T('block')}</button></div>} /></div>)}</>}
    {res.groups?.length > 0 && <><h3>Groups</h3>{res.groups.map((g: any) => <div key={g.id} className="list-item card" style={{ marginBottom: 8 }}><div className="avatar">{g.name.slice(0, 2).toUpperCase()}</div><div className="grow"><b>{g.name}</b><div className="muted small">{g.memberCount} members · {g.description}</div></div>{g.isMember ? <span className="chip">Member · {g.myRole}</span> : <button className="btn sm" onClick={async () => { try { const r = await api(`/api/groups/${g.id}/join`, { method: 'POST', json: {} }); notify(r.pending ? 'Join request sent' : 'Joined 🎉'); load(); } catch (e: any) { notify(e.message, true); } }}>{T('join')}</button>}</div>)}</>}
    {res.channels?.length > 0 && <><h3>Channels</h3>{res.channels.map((c: any) => <div key={c.id} className="list-item card" style={{ marginBottom: 8 }}><div className="avatar">📢</div><div className="grow"><b>{c.name}</b><div className="muted small">{c.subscriberCount} subscribers · {c.description}</div></div>{c.isMember ? <span className="chip">Subscribed · {c.myRole}</span> : <button className="btn sm" onClick={async () => { try { await api(`/api/channels/${c.id}/subscribe`, { method: 'POST', json: {} }); notify('Subscribed 🎉'); load(); } catch (e: any) { notify(e.message, true); } }}>{T('subscribe')}</button>}</div>)}</>}
    {!res.users?.length && !res.groups?.length && !res.channels?.length && <div className="card" style={{ textAlign: 'center' }}><p className="muted">No results. Try another search.</p></div>}
  </div>);
}

// ---------- Profile ----------
function Profile({ user, setUser, notify, T, lang, setLang, dark, setDark, logout, licensed, onLicensed }: any) {
  const [licKey, setLicKey] = useState('');
  const [form, setForm] = useState({ displayName: user.displayName || '', bio: user.bio || '', username: user.username || '', photoUrl: user.photoUrl || '', onlinePrivacy: user.onlinePrivacy, lastSeenPrivacy: user.lastSeenPrivacy });
  const [blocked, setBlocked] = useState<any[]>([]); const [notifs, setNotifs] = useState<any[]>([]);
  const load = async () => { try { setBlocked(await api('/api/me/blocked')); } catch {} try { setNotifs(await api('/api/notifications')); } catch {} };
  useEffect(() => { load(); }, []);
  async function save() { try { const r = await api('/api/me/profile', { method: 'PATCH', json: { ...form, language: lang } }); setUser(r.user); notify('Profile saved ✅'); } catch (e: any) { notify(e.message, true); } }
  return (<div><div className="card row"><Av u={user} size={64} /><div className="grow"><h2 style={{ margin: 0 }}>{user.displayName}</h2><div className="muted">@{user.username} · Telegram ID {user.telegramId}</div><div className="chip" style={{ color: 'var(--gold)', marginTop: 4 }}>✨ {T('licensed')}</div><div className="muted small" style={{ marginTop: 4 }}>{user.bio}</div></div></div>
    <div className="two" style={{ marginTop: 14 }}>
      <div className="card"><h3 style={{ marginTop: 0 }}>{T('settings')}</h3>
        <label>Display name</label><input value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} />
        <label>Username</label><input value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} />
        <label>Bio</label><textarea rows={3} value={form.bio} onChange={(e) => setForm({ ...form, bio: e.target.value })} />
        <label>Photo URL</label><input value={form.photoUrl} onChange={(e) => setForm({ ...form, photoUrl: e.target.value })} placeholder="https://…" />
        <label>{T('language')}</label><select value={lang} onChange={(e) => setLang(e.target.value as Lang)}><option value="en">English</option><option value="my">မြန်မာ</option></select>
        <label>Online status privacy</label><select value={form.onlinePrivacy} onChange={(e) => setForm({ ...form, onlinePrivacy: e.target.value })}><option value="everyone">Everyone</option><option value="nobody">Nobody</option></select>
        <label>Last seen privacy</label><select value={form.lastSeenPrivacy} onChange={(e) => setForm({ ...form, lastSeenPrivacy: e.target.value })}><option value="everyone">Everyone</option><option value="nobody">Nobody</option></select>
        <div className="row" style={{ marginTop: 14 }}><button className="btn" onClick={save}>{T('save')}</button><button className="btn ghost" onClick={() => setDark(!dark)}>{dark ? '☀️ Light' : '🌙 Dark'}</button><button className="btn danger" onClick={logout}>{T('logout')}</button></div>
        {!licensed && <div style={{ marginTop: 16, borderTop: '1px solid var(--line)', paddingTop: 12 }}><label>🔑 License key</label><div className="row"><input value={licKey} onChange={(e) => setLicKey(e.target.value)} placeholder="TG-XXXX-XXXX-XXXX-XXXX" style={{ textTransform: 'uppercase' }} /><button className="btn gold" onClick={async () => { try { await api('/api/licenses/activate', { method: 'POST', json: { key: licKey } }); notify('✅ License activated'); onLicensed?.(); } catch (e: any) { notify(e.message, true); } }}>Activate</button></div><p className="muted small">Admins can activate here (Admin tab → generate a key first).</p></div>}
      </div>
      <div style={{ display: 'grid', gap: 14, alignContent: 'start' }}>
        <div className="card"><div className="row"><h3 className="grow" style={{ margin: 0 }}>🔔 {T('notifications')}</h3><button className="btn ghost sm" onClick={async () => { await api('/api/notifications/read', { method: 'PATCH', json: {} }); load(); }}>Mark all read</button></div>
          {notifs.length === 0 ? <p className="muted small">No notifications.</p> : notifs.slice(0, 20).map((n: any) => <div key={n.id} className="row small" style={{ padding: '7px 0', borderBottom: '1px solid var(--line)', opacity: n.isRead ? 0.6 : 1 }}><span className="grow"><b>{n.title}</b> {n.body && <span className="muted">· {n.body}</span>}<div className="muted">{fmt(n.createdAt)}</div></span></div>)}</div>
        <div className="card"><h3 style={{ marginTop: 0 }}>🚫 {T('blocked')}</h3>{blocked.length === 0 ? <p className="muted small">No blocked users.</p> : blocked.map((u: any) => <div key={u.id} className="row small" style={{ padding: '6px 0' }}><span className="grow">@{u.username}</span><button className="btn ghost sm" onClick={async () => { await api(`/api/users/${u.id}/block`, { method: 'DELETE' }); load(); }}>{T('unblock')}</button></div>)}</div>
      </div>
    </div></div>);
}

// ---------- Admin ----------
function Admin({ notify, T, user }: any) {
  const [stats, setStats] = useState<any>(null); const [licenses, setLicenses] = useState<any[]>([]); const [users, setUsers] = useState<any[]>([]); const [reports, setReports] = useState<any[]>([]); const [audit, setAudit] = useState<any[]>([]); const [cfg, setCfg] = useState<any[]>([]); const [groups, setGroups] = useState<any[]>([]); const [channels, setChannels] = useState<any[]>([]);
  const [genForm, setGenForm] = useState({ count: 1, lifetime: true, expiresAt: '', note: '' }); const [rawKeys, setRawKeys] = useState<string[]>([]); const [q, setQ] = useState(''); const [statusF, setStatusF] = useState(''); const [cfgForm, setCfgForm] = useState({ key: '', value: '' }); const [roles, setRoles] = useState<any[]>([]);
  const load = async () => { try { setStats(await api('/api/admin/stats')); setLicenses(await api(`/api/admin/licenses?q=${encodeURIComponent(q)}&status=${statusF}`)); setReports(await api('/api/admin/reports')); if (user.role !== 'moderator') { setAudit(await api('/api/admin/audit-logs')); setCfg(await api('/api/admin/config')); setRoles(await api('/api/admin/roles')); } setGroups(await api('/api/admin/groups')); setChannels(await api('/api/admin/channels')); } catch (e: any) { notify(e.message, true); } };
  const loadUsers = async () => { try { setUsers(await api('/api/admin/users')); } catch {} };
  useEffect(() => { load(); loadUsers(); }, [q, statusF]);
  async function gen() { try { const r = await api('/api/admin/licenses', { method: 'POST', json: { count: genForm.count, lifetime: genForm.lifetime, expiresAt: genForm.expiresAt || undefined, note: genForm.note } }); setRawKeys(r.keys); notify(`Generated ${r.keys.length} license(s). Copy them now — shown once only!`); load(); } catch (e: any) { notify(e.message, true); } }
  return (<div><h2 style={{ marginTop: 0 }}>🛡️ {T('adminDash')}</h2>
    {stats && <div className="grid cols4">{[[T('totalUsers'), stats.totalUsers], [T('activated'), stats.activatedUsers], [`${T('messages')}`, stats.totalMessages], ['License usage', `${stats.licenseUsage}%`], ['Groups', stats.totalGroups], ['Channels', stats.totalChannels], ['Conversations', stats.totalConversations], ['Suspended', stats.suspendedUsers]].map(([k, v]: any) => <div key={k} className="card" style={{ textAlign: 'center' }}><div className="stat">{v}</div><div className="muted small">{k}</div></div>)}</div>}
    <div className="card" style={{ marginTop: 14 }}><h3 style={{ marginTop: 0 }}>🔑 {T('generateLic')}</h3><div className="row" style={{ flexWrap: 'wrap' }}>
      <label style={{ margin: 0 }}>Count <input type="number" min={1} max={100} style={{ width: 80, display: 'inline-block' }} value={genForm.count} onChange={(e) => setGenForm({ ...genForm, count: Number(e.target.value) })} /></label>
      <label style={{ margin: 0 }}><input type="checkbox" style={{ width: 'auto' }} checked={genForm.lifetime} onChange={(e) => setGenForm({ ...genForm, lifetime: e.target.checked })} /> Lifetime</label>
      {!genForm.lifetime && <input type="date" style={{ width: 170 }} value={genForm.expiresAt} onChange={(e) => setGenForm({ ...genForm, expiresAt: e.target.value })} />}
      <input style={{ width: 180 }} placeholder="Note (optional)" value={genForm.note} onChange={(e) => setGenForm({ ...genForm, note: e.target.value })} />
      <button className="btn gold" onClick={gen}>{T('generateLic')}</button></div>
      {rawKeys.length > 0 && <div style={{ marginTop: 12 }}><b style={{ color: 'var(--gold)' }}>⚠️ Copy now — raw keys are shown once and never stored:</b><pre>{rawKeys.join('\n')}</pre><button className="btn ghost sm" onClick={() => { navigator.clipboard?.writeText(rawKeys.join('\n')); notify('Copied'); }}>Copy all</button></div>}
    </div>
    <div className="card" style={{ marginTop: 14 }}><div className="row"><h3 className="grow" style={{ margin: 0 }}>Licenses</h3><input style={{ width: 170 }} placeholder="Search prefix…" value={q} onChange={(e) => setQ(e.target.value)} /><select style={{ width: 140 }} value={statusF} onChange={(e) => setStatusF(e.target.value)}><option value="">All</option><option>unused</option><option>active</option><option>expired</option><option>revoked</option></select></div>
      <div style={{ overflowX: 'auto' }}><table><thead><tr><th>Prefix</th><th>Status</th><th>Expires</th><th>Bound user</th><th>Note</th><th>Actions</th></tr></thead><tbody>
        {licenses.map((l: any) => <tr key={l.id}><code>{l.keyPrefix}…</code><td><span className="chip">{l.status}</span></td><td className="muted">{l.expiresAt ? fmt(l.expiresAt) : 'Lifetime'}</td><td>{l.boundUser ? `@${l.boundUser.username}` : '—'}</td><td className="muted">{l.note || ''}</td><td>{l.status !== 'revoked' && <><button className="btn danger sm" onClick={async () => { if (!confirm('Revoke this license? Access ends immediately.')) return; await api(`/api/admin/licenses/${l.id}/revoke`, { method: 'POST', json: {} }); load(); }}>{T('revoke')}</button>{' '}<button className="btn ghost sm" onClick={async () => { await api(`/api/admin/licenses/${l.id}`, { method: 'PATCH', json: { lifetime: true } }); notify('Set to lifetime'); load(); }}>Lifetime</button></>}</td></tr>)}
      </tbody></table></div></div>
    <div className="card" style={{ marginTop: 14 }}><h3 style={{ marginTop: 0 }}>Users</h3><div style={{ overflowX: 'auto' }}><table><thead><tr><th>User</th><th>Role</th><th>Status</th><th>Actions</th></tr></thead><tbody>
      {users.map((u: any) => <tr key={u.id}><td>@{u.username} <span className="muted">({u.telegramId})</span></td><td>{u.role}{user.role === 'superadmin' && <select style={{ width: 120, padding: '4px 6px', display: 'inline-block', marginLeft: 6 }} value={u.role} onChange={async (e) => { await api(`/api/admin/users/${u.id}/role`, { method: 'PATCH', json: { role: e.target.value } }); loadUsers(); }}><option>user</option><option>moderator</option><option>admin</option><option>superadmin</option></select>}</td><td>{u.suspended ? '🚫 Suspended' : 'Active'}</td><td>{u.suspended ? <button className="btn sm" onClick={async () => { await api(`/api/admin/users/${u.id}/reactivate`, { method: 'POST', json: {} }); loadUsers(); }}>{T('reactivate')}</button> : <button className="btn danger sm" onClick={async () => { await api(`/api/admin/users/${u.id}/suspend`, { method: 'POST', json: {} }); loadUsers(); }}>{T('suspend')}</button>}</td></tr>)}
    </tbody></table></div></div>
    <div className="two" style={{ marginTop: 14 }}>
      <div className="card"><h3 style={{ marginTop: 0 }}>🚩 Reports</h3>{reports.length === 0 ? <p className="muted small">No reports.</p> : reports.map((r: any) => <div key={r.id} className="small" style={{ padding: '7px 0', borderBottom: '1px solid var(--line)' }}><b>{r.targetType}</b> · {r.reason || '—'} <span className="chip">{r.status}</span><div className="muted">by @{r.reporter?.username} · {fmt(r.createdAt)}</div><div className="row" style={{ marginTop: 4 }}><button className="btn sm" onClick={async () => { await api(`/api/admin/reports/${r.id}`, { method: 'PATCH', json: { status: 'resolved' } }); load(); }}>Resolve</button><button className="btn ghost sm" onClick={async () => { await api(`/api/admin/reports/${r.id}`, { method: 'PATCH', json: { status: 'dismissed' } }); load(); }}>Dismiss</button></div></div>)}</div>
      <div className="card"><h3 style={{ marginTop: 0 }}>Groups & Channels</h3>{groups.map((g: any) => <div key={g.id} className="row small" style={{ padding: '5px 0' }}><span className="grow">👥 {g.name} ({g.memberCount})</span><button className="btn danger sm" onClick={async () => { if (confirm('Delete group?')) { await api(`/api/admin/groups/${g.id}`, { method: 'DELETE' }); load(); } }}>Delete</button></div>)}{channels.map((c: any) => <div key={c.id} className="row small" style={{ padding: '5px 0' }}><span className="grow">📢 {c.name} ({c.subscriberCount})</span><button className="btn danger sm" onClick={async () => { if (confirm('Delete channel?')) { await api(`/api/admin/channels/${c.id}`, { method: 'DELETE' }); load(); } }}>Delete</button></div>)}</div>
    </div>
    {user.role !== 'moderator' && <><div className="card" style={{ marginTop: 14 }}><h3 style={{ marginTop: 0 }}>⚙️ System config</h3>{cfg.map((c: any) => <div key={c.key} className="small muted">{c.key} = {c.value}</div>)}<div className="row" style={{ marginTop: 8 }}><input placeholder="key" style={{ width: 200 }} value={cfgForm.key} onChange={(e) => setCfgForm({ ...cfgForm, key: e.target.value })} /><input placeholder="value" value={cfgForm.value} onChange={(e) => setCfgForm({ ...cfgForm, value: e.target.value })} /><button className="btn sm" onClick={async () => { await api('/api/admin/config', { method: 'PATCH', json: cfgForm }); load(); }}>Set</button></div>
      <h4>Roles & permissions</h4>{roles.map((r: any) => <div key={r.id} className="small"><b>{r.name}</b>: {(r.permissions || []).join(', ') || '—'}</div>)}</div>
      <div className="card" style={{ marginTop: 14 }}><h3 style={{ marginTop: 0 }}>📜 Audit logs</h3><div style={{ maxHeight: 300, overflow: 'auto' }}>{audit.map((a: any) => <div key={a.id} className="small" style={{ padding: '5px 0', borderBottom: '1px solid var(--line)' }}><b>{a.action}</b> <span className="muted">{a.target} {a.details} · {fmt(a.createdAt)}</span></div>)}</div></div></>}
  </div>);
}
