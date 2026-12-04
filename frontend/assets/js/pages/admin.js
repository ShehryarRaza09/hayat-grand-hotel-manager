// Login, User Management (users, roles, approved computers, activity log), hotel settings, profile & 2-step, SMS.
import { S, api, esc, fdt, fdate, badge, icon, modal, toast, fail, confirmBox, can, isAdmin, initials, num } from '../core.js';
import { table, pager, debounce, readForm } from '../ui.js';

// =================================================================== LOGIN
export function loginPage(root, onDone) {
  root.innerHTML = `<div class="login-wrap"><div class="login-hero"><div class="row"><div class="brand-mark">H</div><b style="font-size:16px" data-hn>Hotel Manager</b></div>
    <div><h1>Run the whole hotel from one calm screen.</h1><p>Front desk, bookings, restaurant, purchases, accounts and reports — kept in sync between the admin and manager computers in real time.</p>
    <div class="feat"><div>${icon('shield')} Encrypted guest IDs</div><div>${icon('monitor')} Approved computers only</div><div>${icon('refresh')} Live sync</div><div>${icon('key')} Role-based access</div></div></div>
    <p class="small" style="color:#8f9bc8">Authorised staff only. All sign-ins are recorded.</p></div>
    <div class="login-panel"><div class="login-card"><div class="brand-mark">H</div><h2 style="margin-top:20px">Sign in</h2><p class="muted" style="margin:0">Use your admin or manager account.</p>
      <form><div data-err></div>
        <div class="field"><label>User ID</label><input class="input" name="username" autocomplete="username" required autofocus></div>
        <div class="field"><label>Password</label><input class="input" type="password" name="password" autocomplete="current-password" required></div>
        <div class="field hidden" data-code><label>6-digit code from your authenticator app</label><input class="input" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6"></div>
        <button class="btn primary block">${icon('login')} Sign in</button></form></div></div></div>`;
  const form = root.querySelector('form'), err = root.querySelector('[data-err]');
  form.onsubmit = async (e) => {
    e.preventDefault(); err.innerHTML = '';
    const btn = form.querySelector('button'); btn.disabled = true;
    try {
      const r = await api('/auth/login', { method: 'POST', body: readForm(form) });
      if (r.need_code) { root.querySelector('[data-code]').classList.remove('hidden'); form.code.focus(); return; }
      onDone();
    } catch (ex) { err.innerHTML = `<div class="alert bad">${icon('alert')}<span>${esc(ex.message)}</span></div>`; } finally { btn.disabled = false; }
  };
}

// =================================================================== USERS
export async function users(el, params, { openNew = false } = {}) {
  const st = { q: '', status: '' };
  el.innerHTML = `<div class="card"><div class="card-h"><div><h3>User list</h3><div class="sub">Admin and manager accounts</div></div>
    <div class="right"><div class="search">${icon('search')}<input class="input" placeholder="User ID, phone, email" data-q></div>
    <select class="input" data-st style="width:auto"><option value="">All</option><option value="active">Active</option><option value="inactive">Inactive</option></select>
    ${isAdmin() ? `<button class="btn primary" data-new>${icon('plus')} Add new user</button>` : ''}</div></div><div data-body></div></div>`;
  const load = async () => {
    const d = await api('/users', { query: st });
    el.querySelector('[data-body]').innerHTML = table([{ label: '#', render: (r, i) => i + 1 },
      { label: 'Full name', render: (u) => `<div class="row" style="flex-wrap:nowrap"><span class="avatar">${initials(u.full_name)}</span><b>${esc(u.full_name)}</b></div>` },
      { label: 'User ID', key: 'username' }, { label: 'Role', render: (u) => `<span class="role-badge">${u.role}</span>` }, { label: 'Phone', key: 'phone' }, { label: 'Email', key: 'email' },
      { label: '2-step', render: (u) => u.totp_enabled ? '<span class="badge good">on</span>' : '<span class="badge plain">off</span>' },
      { label: 'Last sign-in', render: (u) => `<span class="small">${fdt(u.last_login)}</span>` }, { label: 'Status', render: (u) => badge(u.status) },
      { label: '', cls: 'actions', render: (u) => isAdmin() ? `<button class="btn sm ghost" data-edit="${u.id}">${icon('edit')}</button>` : '' }], d.items);
    el._users = d.items;
  };
  const edit = (u) => modal({ title: u ? `Edit ${u.full_name}` : 'Add new user', body: `<form class="form-grid" style="grid-template-columns:1fr 1fr">
      <div class="field"><label>Full name *</label><input class="input" name="full_name" value="${esc(u?.full_name || '')}" required></div>
      <div class="field"><label>User ID *</label><input class="input" name="username" value="${esc(u?.username || '')}" ${u ? 'readonly' : 'required'} autocomplete="off"></div>
      <div class="field"><label>Role</label><select class="input" name="role"><option value="manager" ${u?.role === 'manager' ? 'selected' : ''}>Manager</option><option value="admin" ${u?.role === 'admin' ? 'selected' : ''}>Admin</option></select></div>
      <div class="field"><label>Status</label><select class="input" name="status"><option value="active">Active</option><option value="inactive" ${u?.status === 'inactive' ? 'selected' : ''}>Inactive</option></select></div>
      <div class="field"><label>Phone</label><input class="input" name="phone" value="${esc(u?.phone || '')}"></div><div class="field"><label>Email</label><input class="input" type="email" name="email" value="${esc(u?.email || '')}"></div>
      <div class="field full"><label>${u ? 'New temporary password (leave empty to keep)' : 'Temporary password *'}</label><input class="input" type="password" name="password" autocomplete="new-password" ${u ? '' : 'required'}>
        <span class="hint">Manager: 8+ characters with letters and numbers. Admin: 12+ with upper- and lower-case letters and numbers. The user must change it at first sign-in.</span></div>
      ${u?.totp_enabled ? `<div class="full"><button type="button" class="btn sm danger" data-reset2fa>Reset 2-step verification</button></div>` : ''}</form>`,
  onOpen: (ov) => ov.querySelector('[data-reset2fa]')?.addEventListener('click', async () => { await api(`/users/${u.id}/reset-2fa`, { method: 'POST' }).catch(fail); toast('2-step reset', 'good'); }),
  actions: [{ label: 'Cancel' }, { label: u ? 'Save' : 'Create user', cls: 'primary', onClick: async (close, ov) => {
    const f = ov.querySelector('form'); if (!f.reportValidity()) return;
    const data = readForm(f);
    if (u) await api(`/users/${u.id}`, { method: 'PUT', body: data }); else await api('/users', { method: 'POST', body: data });
    close(); toast('Saved', 'good'); load();
  } }] });
  el.querySelector('[data-q]').oninput = debounce((e) => { st.q = e.target.value; load(); }, 250);
  el.querySelector('[data-st]').onchange = (e) => { st.status = e.target.value; load(); };
  el.querySelector('[data-new]')?.addEventListener('click', () => edit(null));
  el.addEventListener('click', (e) => { const t = e.target.closest('[data-edit]'); if (t) edit(el._users.find((u) => u.id === +t.dataset.edit)); });
  await load();
  if (openNew && isAdmin()) edit(null);
  return { refresh: load, modules: ['users'] };
}

export async function roles(el) {
  const d = await api('/roles');
  const p = d.manager;
  el.innerHTML = `<div class="card" style="max-width:860px"><div class="card-h"><div><h3>User role setup</h3><div class="sub">Choose what the <b>Manager</b> can see and change. The Admin always has full access.</div></div></div>
    <div class="table-wrap"><table class="t perm"><thead><tr><th>Section</th><th>Admin</th><th>Manager can view</th><th>Manager can add / edit</th></tr></thead><tbody>
    ${d.modules.map((m) => `<tr><td><b>${esc(m.label)}</b>${m.key === 'finance_figures' ? '<div class="small muted">Revenue, prices and totals on dashboard &amp; booking history; P&amp;L, cashflow, expenses</div>' : ''}</td><td>${icon('check')}</td>
      <td><label class="switch"><input type="checkbox" data-m="${m.key}" data-k="view" ${p[m.key].view ? 'checked' : ''}><span></span></label></td>
      <td>${m.key === 'finance_figures' || m.key === 'dashboard' ? '—' : `<label class="switch"><input type="checkbox" data-m="${m.key}" data-k="edit" ${p[m.key].edit ? 'checked' : ''}><span></span></label>`}</td></tr>`).join('')}</tbody></table></div>
    <div class="card-b row"><div class="muted small">Managers who are signed in get the new permissions after they reload the page.</div><div class="spacer"></div><button class="btn primary" data-save>${icon('check')} Save permissions</button></div></div>`;
  el.addEventListener('change', (e) => {
    const t = e.target.closest('[data-m]'); if (!t) return;
    const pair = (k) => el.querySelector(`[data-m="${t.dataset.m}"][data-k="${k}"]`);
    if (t.dataset.k === 'edit' && t.checked) pair('view').checked = true;
    if (t.dataset.k === 'view' && !t.checked && pair('edit')) pair('edit').checked = false;
  });
  el.querySelector('[data-save]').onclick = async () => {
    const body = {};
    d.modules.forEach((m) => { body[m.key] = { view: !!el.querySelector(`[data-m="${m.key}"][data-k="view"]`)?.checked, edit: !!el.querySelector(`[data-m="${m.key}"][data-k="edit"]`)?.checked }; });
    try { await api('/roles/manager', { method: 'PUT', body }); toast('Permissions saved', 'good'); } catch (e) { fail(e); }
  };
  return { modules: [] };
}

export async function devices(el) {
  const load = async () => {
    const [d, s, set] = await Promise.all([api('/devices'), api('/sessions'), api('/settings')]);
    el.innerHTML = `<div class="stack">
      <div class="card"><div class="card-h"><div><h3>Approved computers</h3><div class="sub">Only approved computers can sign in. A user's first computer is approved automatically; any other computer waits here for your approval.</div></div>
        <div class="right"><label class="check"><span class="switch"><input type="checkbox" data-lock ${set.device_lock === '1' ? 'checked' : ''}><span></span></span> Computer approval ${set.device_lock === '1' ? 'ON' : 'OFF'}</label></div></div>
        ${d.items.some((x) => x.status === 'pending') ? `<div class="card-b" style="padding-bottom:0"><div class="alert warn">${icon('alert')} ${d.items.filter((x) => x.status === 'pending').length} computer(s) are waiting for approval.</div></div>` : ''}
        ${table([{ label: '#', render: (x) => x.id }, { label: 'Computer', render: (x) => `<b>${esc(x.name)}</b><div class="small muted" title="${esc(x.user_agent)}">${esc((x.user_agent || '').slice(0, 60))}…</div>` },
          { label: 'User', render: (x) => `${esc(x.full_name)} <span class="role-badge">${x.role}</span>` }, { label: 'First seen', render: (x) => fdt(x.first_seen) }, { label: 'Last seen', render: (x) => fdt(x.last_seen) },
          { label: 'Status', render: (x) => badge(x.status) },
          { label: '', cls: 'actions', render: (x) => `${x.status !== 'approved' ? `<button class="btn sm good" data-s="approved" data-id="${x.id}">Approve</button>` : ''}
            ${x.status === 'approved' ? `<button class="btn sm danger" data-s="revoked" data-id="${x.id}">Revoke</button>` : ''} <button class="btn sm ghost" data-name="${x.id}" title="Rename">${icon('edit')}</button>
            <button class="btn sm ghost danger" data-del="${x.id}" title="Remove">${icon('trash')}</button>` }], d.items, { empty: 'No computers yet' })}</div>
      <div class="card"><div class="card-h"><h3>Signed-in sessions</h3></div>${table([{ label: 'User', render: (x) => `${esc(x.full_name)} <span class="role-badge">${x.role}</span>` }, { label: 'Computer', key: 'device' }, { label: 'IP', key: 'ip' },
        { label: 'Signed in', render: (x) => fdt(x.created_at) }, { label: 'Last activity', render: (x) => fdt(x.last_seen) }, { label: 'Expires', render: (x) => fdt(x.expires_at) }], s.items)}</div></div>`;
  };
  el.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-s],[data-del],[data-name]'); if (!t) return;
    try {
      if (t.dataset.s) await api(`/devices/${t.dataset.id}`, { method: 'PUT', body: { status: t.dataset.s } });
      if (t.dataset.del && await confirmBox('Remove this computer? It will need approval again to sign in.', { ok: 'Remove', danger: true })) await api(`/devices/${t.dataset.del}`, { method: 'DELETE' });
      if (t.dataset.name) { const n = prompt('Name this computer (e.g. "Reception PC")'); if (n) await api(`/devices/${t.dataset.name}`, { method: 'PUT', body: { name: n } }); }
      load();
    } catch (err) { fail(err); }
  });
  el.addEventListener('change', async (e) => {
    if (!e.target.matches('[data-lock]')) return;
    if (!e.target.checked && !await confirmBox('Turn off computer approval? Any computer with a valid password will then be able to sign in.', { ok: 'Turn off', danger: true })) { e.target.checked = true; return; }
    await api('/settings', { method: 'PUT', body: { device_lock: e.target.checked ? '1' : '0' } }).catch(fail); load();
  });
  await load();
  return { refresh: load, modules: ['users'] };
}

export async function auditLog(el) {
  const st = { q: '', page: 1, size: 50 };
  el.innerHTML = `<div class="card"><div class="card-h"><div><h3>Activity log</h3><div class="sub">Every sign-in and change, with who did it and from where</div></div>
    <div class="right"><div class="search">${icon('search')}<input class="input" placeholder="User, action, record" data-q></div></div></div><div data-body></div></div>`;
  const load = async () => {
    const d = await api('/audit', { query: st });
    el.querySelector('[data-body]').innerHTML = table([{ label: 'Time', render: (a) => fdt(a.created_at) }, { label: 'User', render: (a) => esc(a.username || '—') },
      { label: 'Action', render: (a) => `<span class="badge ${a.action.includes('fail') || a.action.includes('block') ? 'bad' : a.action === 'login' ? 'good' : 'plain'}">${esc(a.action.replace(/_/g, ' '))}</span>` },
      { label: 'Record', render: (a) => `${esc(a.entity || '')} ${esc(a.entity_id || '')}` }, { label: 'Detail', key: 'detail' }, { label: 'IP', key: 'ip' }], d.items) + pager(d.total, st.page, st.size);
  };
  el.querySelector('[data-q]').oninput = debounce((e) => { st.q = e.target.value; st.page = 1; load(); }, 250);
  el.addEventListener('click', (e) => { const p = e.target.closest('[data-page]'); if (p) { st.page = +p.dataset.page; load(); } });
  await load();
  return { refresh: load, modules: ['users'] };
}

export async function settings(el) {
  const s = await api('/settings');
  el.innerHTML = `<div class="card" style="max-width:860px"><div class="card-h"><div><h3>Hotel settings</h3><div class="sub">Shown on bills, receipts and printed reports</div></div></div>
    <form class="card-b stack"><div class="form-grid">
      ${[['hotel_name', 'Hotel name'], ['address', 'Address'], ['phone', 'Phone'], ['email', 'Email'], ['website', 'Website'], ['currency', 'Currency symbol'], ['default_tax', 'Default room tax / GST %']]
        .map(([k, l]) => `<div class="field"><label>${l}</label><input class="input" name="${k}" value="${esc(s[k] || '')}"></div>`).join('')}</div>
      <h4>Security</h4>
      <label class="check"><span class="switch"><input type="checkbox" name="device_lock" ${s.device_lock === '1' ? 'checked' : ''}><span></span></span> Only approved computers can sign in</label>
      <label class="check"><span class="switch"><input type="checkbox" name="require_admin_2fa" ${s.require_admin_2fa === '1' ? 'checked' : ''}><span></span></span> Require 2-step verification for admin accounts</label>
      <div><button class="btn primary">${icon('check')} Save settings</button></div></form></div>`;
  el.querySelector('form').onsubmit = async (e) => {
    e.preventDefault();
    const f = readForm(e.target); f.device_lock = f.device_lock ? '1' : '0'; f.require_admin_2fa = f.require_admin_2fa ? '1' : '0';
    try { await api('/settings', { method: 'PUT', body: f }); Object.assign(S.settings, f); toast('Settings saved', 'good'); } catch (err) { fail(err); }
  };
  return { modules: [] };
}

// =================================================================== PROFILE
export async function profile(el) {
  const u = S.me;
  el.innerHTML = `<div class="grid g2" style="max-width:1100px;align-items:start">
    <div class="card"><div class="card-h"><h3>My account</h3></div><div class="card-b stack">
      <div class="row"><span class="avatar" style="width:56px;height:56px;font-size:20px">${initials(u.full_name)}</span><div><h3>${esc(u.full_name)}</h3><span class="role-badge">${u.role}</span></div></div>
      <dl class="kv"><dt>User ID</dt><dd>${esc(u.username)}</dd><dt>Last sign-in</dt><dd>${fdt(u.last_login)}</dd><dt>Session length</dt><dd>${S.policy.session_hours} h, signs out after ${S.policy.idle_minutes} min idle</dd></dl></div></div>
    <div class="stack">
      <div class="card"><div class="card-h"><h3>Change password</h3></div><form class="card-b stack" data-pw>
        ${u.must_change_password ? `<div class="alert warn">${icon('alert')} Please choose your own password now.</div>` : ''}
        <div class="field"><label>Current password</label><input class="input" type="password" name="current" required autocomplete="current-password"></div>
        <div class="field"><label>New password</label><input class="input" type="password" name="new" required minlength="${S.policy.min_len}" autocomplete="new-password"><span class="hint">At least ${S.policy.min_len} characters, letters and numbers${u.role === 'admin' ? ', upper- and lower-case' : ''}.</span></div>
        <div class="field"><label>Repeat new password</label><input class="input" type="password" name="again" required autocomplete="new-password"></div>
        <div><button class="btn primary">Update password</button></div></form></div>
      <div class="card"><div class="card-h"><h3>2-step verification</h3>${u.totp_enabled ? '<span class="badge good">on</span>' : '<span class="badge plain">off</span>'}</div><div class="card-b stack" data-2fa>
        <p class="muted" style="margin:0">After your password, you'll also enter a 6-digit code from an authenticator app (Google Authenticator, Microsoft Authenticator…) on your phone.</p>
        ${u.totp_enabled ? '<div><button class="btn danger" data-off>Turn off</button></div>' : '<div><button class="btn primary" data-on>Set up 2-step verification</button></div>'}</div></div></div></div>`;
  el.querySelector('[data-pw]').onsubmit = async (e) => {
    e.preventDefault(); const f = readForm(e.target);
    if (f.new !== f.again) return toast('The new passwords do not match', 'bad');
    try { await api('/auth/password', { method: 'POST', body: f }); S.me.must_change_password = false; e.target.reset(); toast('Password changed. Other sign-ins were signed out.', 'good'); } catch (err) { fail(err); }
  };
  el.querySelector('[data-on]')?.addEventListener('click', async () => {
    const s = await api('/auth/totp/setup', { method: 'POST' });
    modal({ title: 'Set up 2-step verification', body: `<ol style="padding-left:18px;margin-top:0;line-height:1.8"><li>Open your authenticator app and choose <b>Enter a setup key</b>.</li><li>Account name: <b>${esc(S.settings.hotel_name)} – ${esc(u.username)}</b>. Key:</li></ol>
      <code class="key">${esc(s.secret.match(/.{1,4}/g).join(' '))}</code><div class="field" style="margin-top:16px"><label>Enter the 6-digit code the app shows</label><input class="input" name="code" inputmode="numeric" maxlength="6"></div>`,
    actions: [{ label: 'Cancel' }, { label: 'Turn on', cls: 'primary', onClick: async (close, ov) => { await api('/auth/totp/enable', { method: 'POST', body: { secret: s.secret, code: ov.querySelector('[name=code]').value } }); close(); S.me.totp_enabled = true; toast('2-step verification is on', 'good'); profile(el); } }] });
  });
  el.querySelector('[data-off]')?.addEventListener('click', () => modal({ title: 'Turn off 2-step verification', body: '<div class="field"><label>Your password</label><input class="input" type="password" name="password"></div>',
    actions: [{ label: 'Cancel' }, { label: 'Turn off', cls: 'danger solid', onClick: async (close, ov) => { await api('/auth/totp/disable', { method: 'POST', body: { password: ov.querySelector('[name=password]').value } }); close(); S.me.totp_enabled = false; profile(el); } }] }));
  return { modules: [] };
}

// =================================================================== SMS
export async function smsSend(el) {
  const tpl = await api('/r/sms_templates', { query: { size: 100 } }).catch(() => ({ items: [] }));
  el.innerHTML = `<div class="grid g-2-1" style="align-items:start"><div class="card"><div class="card-h"><div><h3>Send SMS</h3><div class="sub">To guests or any number</div></div></div>
    <form class="card-b stack"><div class="field"><label>Template</label><select class="input" data-tpl><option value="">— None —</option>${tpl.items.map((t) => `<option value="${t.id}">${esc(t.name)}</option>`).join('')}</select></div>
    <div class="field"><label>Phone numbers *</label><textarea class="input" name="to" placeholder="03001234567, 03111234567" required></textarea><span class="hint">Separate numbers with commas or new lines.</span></div>
    <div class="field"><label>Message *</label><textarea class="input" name="message" maxlength="480" required></textarea><span class="hint" data-len>0 / 160</span></div>
    <div><button class="btn primary">${icon('message')} Send</button></div></form></div>
    <div class="card"><div class="card-h"><h3>Gateway</h3></div><div class="card-b small muted">Messages are sent through the SMS provider set in the server's <code>HM_SMS_URL</code> setting. Without it, messages are saved as <b>queued</b> so nothing is lost.</div></div></div>`;
  const f = el.querySelector('form');
  el.querySelector('[data-tpl]').onchange = (e) => { const t = tpl.items.find((x) => String(x.id) === e.target.value); if (t) { f.message.value = t.body; f.message.dispatchEvent(new Event('input')); } };
  f.message.oninput = () => { el.querySelector('[data-len]').textContent = `${f.message.value.length} / ${Math.ceil(Math.max(1, f.message.value.length) / 160) * 160}`; };
  f.onsubmit = async (e) => {
    e.preventDefault();
    try { const r = await api('/sms/send', { method: 'POST', body: readForm(f) }); toast(`${r.results.length} message(s): ${[...new Set(r.results.map((x) => x.status))].join(', ')}`, 'good'); f.reset(); } catch (err) { fail(err); }
  };
  return { modules: [] };
}

export async function smsHistory(el) {
  const st = { page: 1, size: 30 };
  el.innerHTML = '<div class="card"><div class="card-h"><h3>SMS history</h3></div><div data-body></div></div>';
  const load = async () => {
    const d = await api('/sms/history', { query: st });
    el.querySelector('[data-body]').innerHTML = table([{ label: 'Sent', render: (m) => fdt(m.created_at) }, { label: 'To', key: 'to_phone' }, { label: 'Message', render: (m) => `<span title="${esc(m.response || '')}">${esc(m.message)}</span>` },
      { label: 'By', key: 'sender' }, { label: 'Status', render: (m) => badge(m.status) }], d.items, { empty: 'No messages yet' }) + pager(d.total, st.page, st.size);
  };
  el.addEventListener('click', (e) => { const p = e.target.closest('[data-page]'); if (p) { st.page = +p.dataset.page; load(); } });
  await load();
  return { refresh: load, modules: ['sms'] };
}
