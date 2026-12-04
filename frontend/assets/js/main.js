// App shell: navigation (same sections as the original system), router, live sync, theme.
import { S, api, esc, icon, toast, can, isAdmin, initials, startLive, stopLive, fail } from './core.js';
import { crudPage, debounce } from './ui.js';
import * as F from './pages/front.js';
import * as B from './pages/bookings.js';
import * as O from './pages/ops.js';
import * as M from './pages/money.js';
import * as A from './pages/admin.js';

// ------------------------------------------------------------------ navigation (mirrors the old sidebar)
const NAV = [
  { label: 'Dashboard', icon: 'dashboard', route: '#/dashboard', module: 'dashboard' },
  { label: 'Front Desk', icon: 'desk', route: '#/frontdesk', module: 'frontdesk' },
  { label: 'User Management', icon: 'users', module: 'users', children: [
    ['Add New User', '#/users/new', { admin: true }], ['User List', '#/users'], ['User Role Setup', '#/users/roles', { admin: true }],
    ['Approved Computers', '#/users/devices', { admin: true }], ['Activity Log', '#/users/audit', { admin: true }], ['Hotel Settings', '#/settings', { admin: true }]] },
  { label: 'Accounts', icon: 'wallet', module: 'accounts', children: [
    ['Cash/Cheque Receive', '#/accounts/receive', { edit: true }], ['Cash/Cheque Pay', '#/accounts/pay', { edit: true }], ['Transaction History', '#/accounts/transactions'],
    ['Cash Book', '#/accounts/cashbook'], ['Receipts and Payment', '#/accounts/receipts-payments'], ['Chart of Accounts', '#/r/chart_accounts']] },
  { label: 'Assets', icon: 'box', module: 'assets', children: [['Asset Information', '#/r/assets'], ['Asset Type', '#/r/asset_types']] },
  { label: 'Banking', icon: 'bank', module: 'banking', children: [['Bank Overview', '#/banking'], ['Deposit / Withdraw', '#/banking/transfer', { edit: true }], ['Bank Accounts', '#/r/bank_accounts']] },
  { label: 'Booking Systems', icon: 'calendar', module: 'bookings', children: [
    ['New Booking', '#/bookings/new', { edit: true }], ['Booking History', '#/bookings/history'], ['Availability Check', '#/bookings/availability'],
    ['Checkout History', '#/bookings/checkouts'], ['Current Guest', '#/bookings/current']] },
  { label: 'Room & Services', icon: 'bed', module: 'rooms', children: [['Rooms', '#/r/rooms'], ['Room Type', '#/r/room_types'], ['Other Services', '#/r/services']] },
  { label: 'Restaurant', icon: 'utensils', module: 'restaurant', children: [
    ['Point of Sales', '#/pos', { edit: true }], ['Sales History', '#/pos/history'], ['Sales Report', '#/reports/sales', { module: 'reports' }], ['Menu List', '#/r/menu_items'],
    ['Menu Category', '#/r/menu_categories'], ['Inventory Information', '#/inventory'], ['Menu Subcategory', '#/r/menu_subcategories'], ['Unit Title Setup', '#/r/units']] },
  { label: 'CRM', icon: 'contact', module: 'crm', children: [['Customer List', '#/r/customers'], ['Guest Feedback', '#/r/feedback']] },
  { label: 'Purchase', icon: 'cart', module: 'purchase', children: [
    ['Item List', '#/r/items'], ['New Purchase Order', '#/purchase/new', { edit: true }], ['Direct Purchase', '#/purchase/direct', { edit: true }],
    ['Purchase Order History', '#/purchase/history'], ['Pending Order', '#/purchase/pending'], ['Supplier Information', '#/r/suppliers']] },
  { label: 'Report', icon: 'chart', module: 'reports', children: [
    ['Sales Report', '#/reports/sales'], ['Purchase Report', '#/reports/purchases'], ['Expenses Report', '#/reports/expenses', { fin: true }],
    ['Cashflow Statement', '#/reports/cashflow', { fin: true }], ['Profit & Loss Account', '#/reports/pnl', { fin: true }], ['Booking History Report', '#/bookings/history', { module: 'bookings' }]] },
  { label: 'SMS', icon: 'message', module: 'sms', children: [['Send SMS', '#/sms/send', { edit: true }], ['SMS History', '#/sms/history'], ['SMS Templates', '#/r/sms_templates']] },
];

const childOk = (g, [, , o = {}]) => (!o.admin || isAdmin()) && can(o.module || g.module, !!o.edit) && (!o.fin || can('finance_figures'));
const visibleNav = () => NAV.map((g) => g.children ? { ...g, children: g.children.filter((c) => childOk(g, c)) } : g)
  .filter((g) => g.children ? g.children.length && (can(g.module) || g.children.length) : can(g.module));

// ------------------------------------------------------------------ routes
const ROUTES = [
  [/^\/dashboard$/, F.dashboard, 'Dashboard'], [/^\/frontdesk$/, F.frontdesk, 'Front Desk'],
  [/^\/booking\/(?<id>\d+)$/, F.folioPage, 'Guest Bill'], [/^\/print\/booking\/(?<id>\d+)$/, F.printBill, 'Invoice'],
  [/^\/bookings\/new$/, B.newBooking, 'New Booking'], [/^\/bookings\/history$/, B.bookingHistory, 'Booking History'], [/^\/bookings\/availability$/, B.availability, 'Availability Check'],
  [/^\/bookings\/checkouts$/, B.checkoutHistory, 'Checkout History'], [/^\/bookings\/current$/, B.currentGuests, 'Current Guest'],
  [/^\/pos$/, O.pos, 'Point of Sales'], [/^\/pos\/history$/, O.salesHistory, 'Sales History'], [/^\/inventory$/, O.inventory, 'Inventory Information'],
  [/^\/purchase\/new$/, (el, p) => O.purchaseForm(el, p, { kind: 'order' }), 'New Purchase Order'], [/^\/purchase\/direct$/, (el, p) => O.purchaseForm(el, p, { kind: 'direct' }), 'Direct Purchase'],
  [/^\/purchase\/history$/, (el, p) => O.purchaseList(el, p, {}), 'Purchase Order History'], [/^\/purchase\/pending$/, (el, p) => O.purchaseList(el, p, { status: 'pending', title: 'Pending Orders' }), 'Pending Order'],
  [/^\/accounts\/receive$/, (el, p) => M.voucherForm(el, p, { direction: 'receive' }), 'Cash/Cheque Receive'], [/^\/accounts\/pay$/, (el, p) => M.voucherForm(el, p, { direction: 'pay' }), 'Cash/Cheque Pay'],
  [/^\/accounts\/transactions$/, M.transactions, 'Transaction History'], [/^\/accounts\/cashbook$/, M.cashbook, 'Cash Book'], [/^\/accounts\/receipts-payments$/, M.receiptsPayments, 'Receipts and Payment'],
  [/^\/banking$/, M.banking, 'Bank Overview'], [/^\/banking\/transfer$/, M.bankTransfer, 'Deposit / Withdraw'],
  [/^\/reports\/sales$/, M.salesReport, 'Sales Report'], [/^\/reports\/purchases$/, M.purchaseReport, 'Purchase Report'], [/^\/reports\/expenses$/, M.expensesReport, 'Expenses Report'],
  [/^\/reports\/cashflow$/, M.cashflow, 'Cashflow Statement'], [/^\/reports\/pnl$/, M.pnl, 'Profit & Loss Account'],
  [/^\/users$/, A.users, 'User List'], [/^\/users\/new$/, (el, p) => A.users(el, p, { openNew: true }), 'Add New User'], [/^\/users\/roles$/, A.roles, 'User Role Setup'],
  [/^\/users\/devices$/, A.devices, 'Approved Computers'], [/^\/users\/audit$/, A.auditLog, 'Activity Log'], [/^\/settings$/, A.settings, 'Hotel Settings'],
  [/^\/profile$/, A.profile, 'My Account'], [/^\/sms\/send$/, A.smsSend, 'Send SMS'], [/^\/sms\/history$/, A.smsHistory, 'SMS History'],
  [/^\/r\/(?<name>\w+)$/, (el, p) => crudPage(el, p.name), null],
];

const app = document.getElementById('app');

async function boot() {
  try {
    const me = await api('/auth/me');
    Object.assign(S, { me: me.user, csrf: me.csrf, perms: me.perms, resources: me.resources, settings: me.settings, policy: me.policy, needs2fa: me.needs_2fa_setup });
  } catch {
    stopLive();
    A.loginPage(app, () => { location.hash = '#/dashboard'; boot(); });
    return;
  }
  document.title = `${S.settings.hotel_name} · Hotel Manager`;
  shell();
  startLive(onLive);
  if (!location.hash || location.hash === '#/login') location.hash = '#/dashboard';
  route();
}

function shell() {
  const nav = visibleNav();
  app.innerHTML = `<div class="app ${localStorage.getItem('hm_collapsed') === '1' ? 'collapsed' : ''}">
    <aside class="sidebar"><div class="side-brand"><div class="brand-mark">${esc(initials(S.settings.hotel_name))}</div><div><b>${esc(S.settings.hotel_name)}</b><span>Hotel management</span></div></div>
      <div class="nav-label">Navigation</div>
      ${nav.map((g, i) => g.children ? `<div class="nav-group" data-g="${i}"><button class="nav-item" data-toggle>${icon(g.icon)}<span>${esc(g.label)}</span>${icon('chev', 'i chev')}</button>
        <div class="nav-sub">${g.children.map(([l, r, o = {}]) => `<a href="${r}">${esc(l)}${o.admin ? '<span class="tag">admin</span>' : ''}</a>`).join('')}</div></div>`
        : `<a class="nav-item" href="${g.route}">${icon(g.icon)}<span>${esc(g.label)}</span></a>`).join('')}
      <div class="side-foot"><button class="nav-item" data-logout>${icon('logout')}<span>Logout</span></button></div></aside>
    <div class="main"><header class="topbar"><button class="icon-btn" data-collapse title="Toggle menu">${icon('menu')}</button>
      <div><div class="crumbs" data-crumb></div><h1 data-title></h1></div>
      <div class="top-right"><span class="clock" data-clock></span><span class="live" title="Live sync between admin and manager"><i></i>Live</span>
        <button class="icon-btn" data-theme title="Light / dark">${icon(document.documentElement.dataset.theme === 'dark' ? 'sun' : 'moon')}</button>
        <div class="user-chip" data-user><span class="avatar">${esc(initials(S.me.full_name))}</span><div><b>${esc(S.me.full_name)}</b><small>${esc(S.me.role)}</small></div>
          <div class="menu hidden" data-menu><a href="#/profile">${icon('user')} My account &amp; password</a>${isAdmin() ? `<a href="#/users/devices">${icon('monitor')} Approved computers</a><a href="#/settings">${icon('settings')} Hotel settings</a>` : ''}<button data-logout>${icon('logout')} Sign out</button></div></div></div></header>
      <main class="content" data-content></main></div></div>`;
  const $ = (s) => app.querySelector(s);
  app.querySelectorAll('[data-toggle]').forEach((b) => b.onclick = () => b.parentElement.classList.toggle('open'));
  $('[data-collapse]').onclick = () => {
    const a = $('.app');
    if (innerWidth < 760) a.classList.toggle('show-side');
    else { a.classList.toggle('collapsed'); localStorage.setItem('hm_collapsed', a.classList.contains('collapsed') ? '1' : '0'); }
  };
  $('[data-theme]').onclick = (e) => {
    const dark = document.documentElement.dataset.theme !== 'dark';
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'; localStorage.setItem('hm_theme', dark ? 'dark' : 'light');
    e.currentTarget.innerHTML = icon(dark ? 'sun' : 'moon'); route();
  };
  $('[data-user]').onclick = (e) => { if (!e.target.closest('[data-menu] a')) $('[data-menu]').classList.toggle('hidden'); };
  document.addEventListener('click', (e) => { if (!e.target.closest('[data-user]')) $('[data-menu]')?.classList.add('hidden'); });
  app.querySelectorAll('[data-logout]').forEach((b) => b.onclick = async () => { await api('/auth/logout', { method: 'POST' }).catch(() => {}); stopLive(); location.hash = ''; location.reload(); });
  const tick = () => { const c = $('[data-clock]'); if (c) c.textContent = new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit' }); };
  tick(); setInterval(tick, 1000);
}

let renderSeq = 0;
async function route() {
  if (!S.me) return;
  const path = (location.hash || '#/dashboard').slice(1);
  if ((S.me.must_change_password || S.needs2fa) && path !== '/profile') { location.hash = '#/profile'; return; }
  const content = app.querySelector('[data-content]');
  const found = ROUTES.map(([re, fn, title]) => [path.match(re), fn, title]).find(([m]) => m);
  // highlight nav
  app.querySelectorAll('.nav-sub a, a.nav-item').forEach((a) => a.classList.toggle('active', a.getAttribute('href') === '#' + path));
  app.querySelectorAll('.nav-group').forEach((g) => { const on = !!g.querySelector('a.active'); g.querySelector('.nav-item').classList.toggle('active', on); if (on) g.classList.add('open'); });
  const activeLink = app.querySelector('.nav-sub a.active');
  const groupLabel = activeLink ? activeLink.closest('.nav-group').querySelector('.nav-item span').textContent : '';
  let title = found?.[2] || (found && S.resources[found[0].groups?.name]?.title) || 'Not found';
  app.querySelector('[data-title]').textContent = title;
  app.querySelector('[data-crumb]').textContent = [S.settings.hotel_name, groupLabel].filter(Boolean).join(' / ');
  app.querySelector('.app').classList.remove('show-side');
  const el = document.createElement('div');
  content.replaceChildren(el);
  S.page = null;
  if (S.me.must_change_password && path === '/profile') toast('Please set your own password to continue', 'bad');
  if (S.needs2fa && path === '/profile') toast('The admin account must turn on 2-step verification', 'bad');
  if (!found) { el.innerHTML = `<div class="empty">${icon('alert')}<div>Page not found</div></div>`; return; }
  el.innerHTML = '<div class="spin"></div>';
  const seq = ++renderSeq;
  try {
    const page = await found[1](el, found[0].groups || {});
    if (seq === renderSeq) S.page = page || null;
  } catch (e) {
    if (seq === renderSeq) el.innerHTML = `<div class="alert bad">${icon('alert')}<span>${esc(e.status === 403 ? 'Your role does not have access to this page.' : e.message)}</span></div>`;
  }
}

// ------------------------------------------------------------------ live sync handler
const pendingRefresh = debounce(() => { S.page?.refresh?.().catch?.(() => {}); }, 400);
function onLive(m) {
  const mine = m.by_id === S.me.id;
  if (m.entity === 'permissions' && !mine) { toast('Your permissions were changed by the admin', 'sync', 'Reloading…'); setTimeout(() => location.reload(), 1500); return; }
  if (m.entity === 'settings' && !mine) { api('/settings').then((s) => Object.assign(S.settings, s)); }
  if (!mine && m.label) toast(`${m.by} (${m.by_role}) · ${m.label}`, 'sync', `${m.entity.replace(/_/g, ' ')} ${m.action}`);
  if (S.page && S.page.refresh && (S.page.modules || []).some((x) => x === m.module || m.module === '*')) pendingRefresh();
}

window.addEventListener('hashchange', route);
// Show/hide button on every password box (login, change password, user forms)
function addEye(inp) {
  if (inp.dataset.eye) return; inp.dataset.eye = '1';
  const wrap = document.createElement('span'); wrap.className = 'pw-wrap';
  inp.replaceWith(wrap); wrap.append(inp);
  const btn = document.createElement('button');
  btn.type = 'button'; btn.className = 'pw-eye'; btn.title = 'Show password'; btn.setAttribute('aria-label', 'Show password'); btn.innerHTML = icon('eye');
  btn.addEventListener('click', () => {
    const show = inp.type === 'password'; inp.type = show ? 'text' : 'password';
    btn.innerHTML = icon(show ? 'eyeoff' : 'eye'); btn.title = show ? 'Hide password' : 'Show password'; btn.setAttribute('aria-label', btn.title);
    inp.focus();
  });
  wrap.append(btn);
}
new MutationObserver(() => document.querySelectorAll('input[type=password]:not([data-eye])').forEach(addEye))
  .observe(document.body, { childList: true, subtree: true });

boot().catch(fail);
