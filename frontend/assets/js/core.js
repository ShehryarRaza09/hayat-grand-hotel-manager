// Core helpers shared by every screen: API calls, formatting, icons, modals, toasts.
export const S = { me: null, csrf: '', perms: {}, resources: {}, settings: {}, page: null };

// ------------------------------------------------------------------ API
export class ApiError extends Error { constructor(status, msg, data) { super(msg); this.status = status; this.data = data; } }

export async function api(path, { method = 'GET', body, query } = {}) {
  let url = '/api' + path;
  if (query) {
    const q = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== '' && v != null));
    if ([...q].length) url += '?' + q;
  }
  const res = await fetch(url, {
    method, credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': S.csrf },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('json') ? await res.json() : await res.text();
  if (!res.ok) {
    const msg = (data && data.detail) || (typeof data === 'string' && data) || res.statusText;
    if (res.status === 401 && S.me && !path.startsWith('/auth/login')) { location.hash = '#/login'; location.reload(); }
    throw new ApiError(res.status, Array.isArray(msg) ? 'Please check the form' : msg, data);
  }
  return data;
}

// ------------------------------------------------------------------ format
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (v) => v == null ? '' : String(v).replace(/[&<>"']/g, (c) => ESC[c]);
export const cur = () => S.settings.currency || 'Rs';
export const money = (v, withCur = true) => v == null || v === '' ? '—' :
  (withCur ? cur() + ' ' : '') + Number(v).toLocaleString('en-PK', { maximumFractionDigits: 0 });
export const num = (v, d = 0) => v == null ? '—' : Number(v).toLocaleString('en-PK', { maximumFractionDigits: d });
export const compact = (v) => { v = Number(v) || 0; return Math.abs(v) >= 1e6 ? (v / 1e6).toFixed(1) + 'M' : Math.abs(v) >= 1e3 ? Math.round(v / 1e3) + 'k' : String(Math.round(v)); };
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const fdate = (s) => { if (!s) return '—'; const [y, m, d] = s.slice(0, 10).split('-'); return `${+d} ${MON[+m - 1]} ${y}`; };
export const fdt = (s) => s ? `${fdate(s)} · ${s.slice(11, 16)}` : '—';
export const today = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
export const addDays = (s, n) => { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + n); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
export const monthStart = () => today().slice(0, 8) + '01';
export const initials = (n) => (n || '?').split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();

const STATUS_TONE = {
  active: 'good', approved: 'good', paid: 'good', received: 'good', checked_out: 'plain', sent: 'good', available: 'good',
  checked_in: 'info', reserved: 'warn', pending: 'warn', queued: 'warn', occupied: 'warn', charged_to_room: 'info',
  inactive: 'plain', cancelled: 'bad', revoked: 'bad', failed: 'bad', dirty: 'warn', checkout: 'bad',
  receive: 'good', pay: 'bad',
};
const STATUS_TEXT = { checked_in: 'In house', checked_out: 'Checked out', charged_to_room: 'Room charge', receive: 'Received', pay: 'Paid' };
export const badge = (s) => s ? `<span class="badge ${STATUS_TONE[s] || ''}">${esc(STATUS_TEXT[s] || String(s).replace(/_/g, ' '))}</span>` : '';

// ------------------------------------------------------------------ icons
const P = {
  dashboard: '<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>',
  desk: '<path d="M3 18h18M5 18a7 7 0 0 1 14 0M12 8V6M10 6h4"/>',
  users: '<circle cx="9" cy="8" r="4"/><path d="M2 21a7 7 0 0 1 14 0M16 3.5a4 4 0 0 1 0 8M22 21a7 7 0 0 0-4-6.3"/>',
  wallet: '<path d="M20 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0 0 4h15v13H5a2 2 0 0 1-2-2V5"/><path d="M16 13h.01"/>',
  box: '<path d="M21 8 12 3 3 8v8l9 5 9-5z"/><path d="m3 8 9 5 9-5M12 13v8"/>',
  bank: '<path d="M3 21h18M4 10h16M12 3 3 8h18zM6 10v8M10 10v8M14 10v8M18 10v8"/>',
  calendar: '<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M8 2v4M16 2v4M3 10h18"/>',
  bed: '<path d="M2 20V6M2 16h20v4M22 16v-4a3 3 0 0 0-3-3h-8v7"/><circle cx="6.5" cy="11.5" r="2.5"/>',
  utensils: '<path d="M4 2v7a3 3 0 0 0 6 0V2M7 2v20M17 2c-2 2-3 5-3 8h4v12"/>',
  contact: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="11" r="2.5"/><path d="M5.5 17a4 4 0 0 1 7 0M15 9h3M15 13h3"/>',
  cart: '<circle cx="9" cy="20" r="1.5"/><circle cx="18" cy="20" r="1.5"/><path d="M2 3h3l2.7 12.4a2 2 0 0 0 2 1.6h8.5a2 2 0 0 0 2-1.5L22 8H6"/>',
  chart: '<path d="M3 3v18h18"/><path d="M7 15l4-4 3 3 5-6"/>',
  message: '<path d="M21 12a8 8 0 0 1-11.6 7.1L3 21l1.9-6.4A8 8 0 1 1 21 12z"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
  chev: '<path d="m9 6 6 6-6 6"/>', search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>', edit: '<path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/>', eyeoff: '<path d="M3 3l18 18M10.6 5.1A10.4 10.4 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.2M6.6 6.6C3.8 8.4 2 12 2 12s3.5 7 10 7c1.9 0 3.5-.6 4.9-1.4M9.9 9.9a3 3 0 0 0 4.2 4.2"/>', eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  print: '<path d="M6 9V2h12v7M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>', menu: '<path d="M3 6h18M3 12h18M3 18h18"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>', check: '<path d="M20 6 9 17l-5-5"/>', refresh: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>', monitor: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 3"/>', login: '<path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4M10 17l5-5-5-5M15 12H3"/>',
  up: '<path d="m18 15-6-6-6 6"/>', down: '<path d="m6 9 6 6 6-6"/>', user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  key: '<circle cx="7.5" cy="15.5" r="4.5"/><path d="m10.7 12.3 9.8-9.8M17 6l3 3M15 8l2 2"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01"/>',
  cash: '<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6 12h.01M18 12h.01"/>',
  door: '<path d="M13 4h3a2 2 0 0 1 2 2v14M2 20h3M13 20h9M10 12v.01M13 4.6v16l-8-1.6V5.6z"/>',
  history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l4 2"/>', list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
  arrowin: '<path d="M12 3v12M7 10l5 5 5-5M5 21h14"/>', arrowout: '<path d="M12 21V9M7 14l5-5 5 5M5 3h14"/>', star: '<path d="m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z"/>',
};
export const icon = (n, cls = 'i') => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${P[n] || P.list}</svg>`;

// ------------------------------------------------------------------ toast / modal
export function toast(msg, tone = '', sub = '') {
  let box = document.querySelector('.toasts');
  if (!box) { box = document.createElement('div'); box.className = 'toasts'; document.body.append(box); }
  const t = document.createElement('div');
  t.className = 'toast ' + tone;
  t.innerHTML = `<div>${esc(msg)}${sub ? `<small>${esc(sub)}</small>` : ''}</div>`;
  box.append(t);
  setTimeout(() => t.remove(), tone === 'bad' ? 6000 : 3800);
}
export const fail = (e) => toast(e.message || 'Something went wrong', 'bad');

/** modal({title, body(html), wide, actions:[{label, cls, onClick(close, root)}]}) → root element */
export function modal({ title, body, wide = false, actions = [], onOpen }) {
  const ov = document.createElement('div');
  ov.className = 'overlay';
  ov.innerHTML = `<div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">
    <div class="modal-h"><h3>${esc(title)}</h3><button class="icon-btn" data-x style="margin-left:auto">${icon('x')}</button></div>
    <div class="modal-b">${body}</div>
    ${actions.length ? `<div class="modal-f">${actions.map((a, i) => `<button class="btn ${a.cls || ''}" data-a="${i}">${a.label}</button>`).join('')}</div>` : ''}
  </div>`;
  const close = () => { ov.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  ov.addEventListener('mousedown', (e) => { if (e.target === ov) close(); });
  ov.querySelector('[data-x]').onclick = close;
  ov.querySelectorAll('[data-a]').forEach((b) => b.onclick = async () => {
    const a = actions[+b.dataset.a];
    if (!a.onClick) return close();
    b.disabled = true;
    try { await a.onClick(close, ov); } catch (e) { fail(e); } finally { b.disabled = false; }
  });
  document.body.append(ov);
  const first = ov.querySelector('input:not([type=hidden]),select,textarea');
  if (first) setTimeout(() => first.focus(), 30);
  onOpen && onOpen(ov, close);
  return ov;
}

export function confirmBox(text, { ok = 'Confirm', danger = false } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const ov = modal({
      title: 'Please confirm', body: `<p style="margin:0">${text}</p>`,
      actions: [{ label: 'Cancel' }, { label: ok, cls: danger ? 'danger solid' : 'primary', onClick: (close) => { done = true; close(); resolve(true); } }],
    });
    new MutationObserver((_, obs) => { if (!document.body.contains(ov)) { obs.disconnect(); if (!done) resolve(false); } }).observe(document.body, { childList: true });
  });
}

// ------------------------------------------------------------------ permission helpers
export const can = (module, edit = false) => !!(S.perms[module] && S.perms[module][edit ? 'edit' : 'view']);
export const isAdmin = () => S.me && S.me.role === 'admin';

// ------------------------------------------------------------------ live sync
// Every few seconds the screen asks the server what changed since last time.
let liveTimer = null, liveOn = false, liveLast = null, liveBusy = false, liveTick = null;
export function startLive(onEvent) {
  stopLive(); liveOn = true; liveLast = null;
  const dot = (on) => document.querySelector('.live')?.classList.toggle('on', on);
  const tick = async () => {
    if (!liveOn || liveBusy) return;
    liveBusy = true;
    try {
      const res = await fetch('/api/changes' + (liveLast == null ? '' : `?after=${liveLast}`), { credentials: 'same-origin', cache: 'no-store' });
      if (res.status === 401) { liveOn = false; location.hash = '#/login'; location.reload(); return; }
      if (!res.ok) throw new Error(res.statusText);
      const d = await res.json();
      const first = liveLast == null;
      liveLast = d.last;
      dot(true);
      if (!first) d.items.forEach(onEvent);
    } catch { dot(false); } finally { liveBusy = false; }
    if (liveOn) liveTimer = setTimeout(tick, document.hidden ? 30000 : 4000);
  };
  if (!liveTick) document.addEventListener('visibilitychange', () => { if (liveOn && !document.hidden) { clearTimeout(liveTimer); liveTick(); } });
  liveTick = tick;
  tick();
}
export const stopLive = () => { liveOn = false; clearTimeout(liveTimer); };
