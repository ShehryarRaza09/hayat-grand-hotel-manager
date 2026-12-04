// Booking Systems: New Booking, Booking History, Availability Check, Checkout History, Current Guest.
import { S, api, esc, money, num, fdate, fdt, badge, icon, toast, can, today, addDays, monthStart, initials } from '../core.js';
import { table, pager, dateFilter, wireDates, printHead, debounce } from '../ui.js';
import { bookingForm, wireBookingForm, ROOM_COLORS } from './front.js';

export async function newBooking(el) {
  const st = { frm: today(), to: addDays(today(), 1), sel: new Set() };
  el.innerHTML = `<div class="grid g-2-1" style="align-items:start">
    <div class="card"><div class="card-h"><div><h3>1 · Choose dates &amp; rooms</h3><div class="sub">Only rooms free for the whole stay are shown as selectable</div></div></div>
      <div class="card-b stack"><div class="row">
        <div class="field"><label>Check-in</label><input class="input" type="date" data-frm value="${st.frm}"></div>
        <div class="field"><label>Check-out</label><input class="input" type="date" data-to value="${st.to}"></div></div>
        <div class="rooms" data-rooms></div></div></div>
    <div class="card"><div class="card-h"><h3>2 · Guest &amp; payment</h3></div><div class="card-b" data-form><div class="empty">${icon('bed')}<div>Select one or more rooms</div></div></div></div></div>`;
  let rooms = [];
  const load = async () => {
    const d = await api('/availability', { query: { frm: st.frm, to: st.to } });
    rooms = d.rooms.filter((r) => r.number !== 'Office');
    [...st.sel].forEach((id) => { if (!rooms.find((r) => r.id === id && r.available)) st.sel.delete(id); });
    el.querySelector('[data-rooms]').innerHTML = rooms.map((r) => `<div class="room ${st.sel.has(r.id) ? 'sel' : ''}" style="--c:${r.available ? ROOM_COLORS.available : 'var(--text-3)'};${r.available ? '' : 'opacity:.45;cursor:not-allowed'}" data-room="${r.id}">
      <span class="st">${r.available ? (st.sel.has(r.id) ? '✓ Selected' : 'Free') : 'Booked'}</span><span class="no">${esc(r.number)}</span><span class="ty">${esc(r.type_name || '')}</span><span class="gu">${money(r.rate)} / night</span></div>`).join('');
    const sel = rooms.filter((r) => st.sel.has(r.id));
    const f = el.querySelector('[data-form]');
    if (!sel.length) { f.innerHTML = `<div class="empty">${icon('bed')}<div>Select one or more rooms</div></div>`; return; }
    f.innerHTML = bookingForm(sel, st.frm);
    f.querySelector('[name=check_out]').value = st.to;
    f.querySelector('[name=check_in]').readOnly = f.querySelector('[name=check_out]').readOnly = true;
    wireBookingForm(f, sel, (res) => { toast(`Booking ${res.order_no} created`, 'good'); location.hash = `#/booking/${res.id}`; });
  };
  el.querySelector('[data-frm]').onchange = (e) => { st.frm = e.target.value; if (st.to <= st.frm) { st.to = addDays(st.frm, 1); el.querySelector('[data-to]').value = st.to; } load(); };
  el.querySelector('[data-to]').onchange = (e) => { st.to = e.target.value; load(); };
  el.addEventListener('click', (e) => {
    const r = e.target.closest('[data-room]'); if (!r) return;
    const room = rooms.find((x) => x.id === +r.dataset.room);
    if (!room.available) return;
    st.sel.has(room.id) ? st.sel.delete(room.id) : st.sel.add(room.id); load();
  });
  await load();
  return { refresh: () => {}, modules: [] };
}

// ------------------------------------------------------------------ history (matches the old printable report columns)
export async function bookingHistory(el, params, { title = 'Booking History', status = '', by = 'check_in', checkout = false } = {}) {
  const st = { frm: status === 'checked_out' ? monthStart() : addDays(today(), -30), to: status === 'checked_out' ? today() : addDays(today(), 30), q: '', status, page: 1, size: 50 };
  const fin = can('finance_figures');
  el.innerHTML = `<div class="stack">${printHead(title)}<div class="card"><div class="card-h"><div><h3>${title}</h3><div class="sub" data-sub></div></div>
    <div class="right"><div class="search">${icon('search')}<input class="input" placeholder="Order, guest or phone" data-q></div>
    <button class="btn" data-print>${icon('print')} Print report</button></div></div>
    <div class="card-b no-print">${dateFilter(st.frm, st.to, status === 'checked_out' ? '' : `<div class="field"><label>Status</label><select class="input" data-st>
      <option value="">All</option><option value="reserved">Reserved</option><option value="checked_in">In house</option><option value="checked_out">Checked out</option><option value="cancelled">Cancelled</option></select></div>`)}</div>
    <div data-sum class="card-b" style="padding-top:0"></div>
    <div data-body><div class="spin"></div></div></div></div>`;
  const load = async () => {
    const d = await api('/bookings', { query: { frm: st.frm, to: st.to, q: st.q, status: st.status, page: st.page, size: st.size, by } });
    el.querySelector('[data-sub]').textContent = `${fdate(st.frm)} – ${fdate(st.to)} · ${num(d.total)} bookings`;
    const s = d.sums;
    el.querySelector('[data-sum]').innerHTML = fin && !checkout ? `<div class="grid g4">${[['Total room rent', s.room_rent], ['Services', s.service], ['Restaurant', s.restaurant], ['Total billed', s.total], ['Collected', s.paid], ['Due', s.due], ['Tax', s.tax]]
      .map(([l, v]) => `<div style="padding:10px 14px;background:var(--surface-2);border-radius:10px"><div class="small muted">${l}</div><b style="font-size:17px">${money(v)}</b></div>`).join('')}</div><div class="small muted" style="margin-top:6px">Totals are for the bookings on this page.</div>` : '';
    const cols = checkout ? [
      { label: 'Booking ID', render: (r) => `<a href="#/booking/${r.id}">${esc(r.order_no)}</a>` }, { label: 'Name', key: 'customer_name' }, { label: 'Phone', key: 'customer_phone' },
      { label: 'Address', key: 'customer_address' }, { label: 'Room', key: 'rooms' }, { label: 'Check in', render: (r) => fdt(r.actual_check_in || r.check_in) },
      { label: 'Check out', render: (r) => fdt(r.actual_check_out || r.check_out) }, { label: 'Due', num: true, render: (r) => r.totals.due > 0.5 ? `<span style="color:var(--bad)">${money(r.totals.due)}</span>` : '—' }]
      : [{ label: '#', render: (r, i) => (st.page - 1) * st.size + i + 1 }, { label: 'Order ID', render: (r) => `<a href="#/booking/${r.id}">${esc(r.order_no)}</a>` },
        { label: 'Customer', render: (r) => `${esc(r.customer_name)}<div class="small muted">${esc(r.customer_phone || '')}</div>` }, { label: 'Room#', key: 'rooms' },
        { label: 'Check in', render: (r) => fdate(r.check_in) }, { label: 'Check out', render: (r) => fdate(r.check_out) },
        ...(fin ? [{ label: 'Room rent', num: true, render: (r) => money(r.totals.room_rent, false) }, { label: 'Service', num: true, render: (r) => money(r.totals.service, false) },
          { label: 'Restaurant', num: true, render: (r) => money(r.totals.restaurant, false) }, { label: 'Total bill', num: true, render: (r) => money(r.totals.total, false) },
          { label: 'Paid', num: true, render: (r) => money(r.totals.paid, false) }, { label: 'Due', num: true, render: (r) => r.totals.due > 0.5 ? `<b style="color:var(--bad)">${money(r.totals.due, false)}</b>` : '0' },
          { label: 'Tax', num: true, render: (r) => money(r.totals.tax, false) }] : []),
        { label: 'Created', render: (r) => `<span class="small">${fdt(r.created_at)}</span>` }, { label: 'Last updated', render: (r) => `<span class="small">${fdt(r.updated_at)}</span>` },
        { label: 'Status', render: (r) => badge(r.status) }];
    el.querySelector('[data-body]').innerHTML = table(cols, d.items, { empty: 'No bookings in this period' }) + pager(d.total, st.page, st.size);
  };
  wireDates(el, ({ frm, to }) => { st.frm = frm; st.to = to; st.page = 1; load(); });
  el.querySelector('[data-st]')?.addEventListener('change', (e) => { st.status = e.target.value; st.page = 1; load(); });
  el.querySelector('[data-q]').oninput = debounce((e) => { st.q = e.target.value; st.page = 1; load(); }, 250);
  el.querySelector('[data-print]').onclick = () => window.print();
  el.addEventListener('click', (e) => { const p = e.target.closest('[data-page]'); if (p) { st.page = +p.dataset.page; load(); } });
  await load();
  return { refresh: load, modules: ['bookings'] };
}

export const checkoutHistory = (el, p) => bookingHistory(el, p, { title: 'Checkout History', status: 'checked_out', by: 'check_out', checkout: true });

export async function currentGuests(el) {
  const load = async () => {
    const d = await api('/guests/current');
    el.innerHTML = `${printHead('Current Guests')}<div class="card"><div class="card-h"><div><h3>Current guests</h3><div class="sub">${d.items.length} booking(s) in house</div></div><div class="right"><button class="btn" data-print>${icon('print')} Print</button></div></div>
      ${table([{ label: 'Guest', render: (r) => `<div class="row" style="flex-wrap:nowrap"><span class="avatar">${initials(r.customer_name)}</span><div><b>${esc(r.customer_name)}</b><div class="small muted">${esc(r.customer_phone || '')}</div></div></div>` },
        { label: 'Room', key: 'rooms' }, { label: 'Order', render: (r) => `<a href="#/booking/${r.id}">${esc(r.order_no)}</a>` }, { label: 'Checked in', render: (r) => fdt(r.actual_check_in) },
        { label: 'Leaves', render: (r) => `${fdate(r.check_out)} ${r.check_out <= today() ? '<span class="badge bad">today</span>' : ''}` },
        ...(can('finance_figures') ? [{ label: 'Bill', num: true, render: (r) => money(r.totals.total) }] : []),
        { label: 'Due', num: true, render: (r) => r.totals.due > 0.5 ? `<b style="color:var(--bad)">${money(r.totals.due)}</b>` : '<span class="badge good">paid</span>' },
        { label: '', cls: 'actions', render: (r) => `<a class="btn sm" href="#/booking/${r.id}">Open bill</a>` }], d.items, { empty: 'No guests in house' })}</div>`;
    el.querySelector('[data-print]').onclick = () => window.print();
  };
  await load();
  return { refresh: load, modules: ['bookings', 'frontdesk'] };
}

export async function availability(el) {
  const st = { frm: today() };
  const load = async () => {
    const d = await api('/availability', { query: { frm: st.frm, to: addDays(st.frm, 1) } });
    const free = d.rooms.filter((r) => r.available && r.number !== 'Office').length;
    el.innerHTML = `<div class="stack"><div class="card"><div class="card-b row">
      <div class="field"><label>Starting</label><input class="input" type="date" data-frm value="${st.frm}"></div>
      <div class="field"><label>&nbsp;</label><div class="row"><button class="btn" data-shift="-7">‹ Week</button><button class="btn" data-shift="7">Week ›</button></div></div>
      <div class="spacer"></div><div><b style="font-size:22px">${free}</b> <span class="muted">rooms free on ${fdate(st.frm)}</span></div>
      ${can('bookings', true) ? `<a class="btn primary" href="#/bookings/new">${icon('plus')} New booking</a>` : ''}</div></div>
      <div class="card"><div class="card-h"><h3>14-day availability</h3><div class="right legend"><span><i style="background:var(--good-soft);border:1px solid var(--good)"></i>Free</span><span><i style="background:var(--st-reserved)"></i>Booked</span></div></div>
      <div class="table-wrap"><table class="t avail"><thead><tr><th>Room</th><th>Type</th>${d.days.map((x) => `<th style="text-align:center">${new Date(x + 'T00:00').toLocaleDateString('en', { weekday: 'short' })}<br>${x.slice(8)}</th>`).join('')}</tr></thead>
      <tbody>${d.rooms.filter((r) => r.number !== 'Office').map((r) => `<tr><td><b>${esc(r.number)}</b></td><td class="small muted">${esc(r.type_name || '')}</td>${d.grid[r.id].map((b, i) => `<td class="cell" title="Room ${esc(r.number)} · ${d.days[i]} · ${b ? 'booked' : 'free'}"><div class="${b ? 'busy' : ''}"></div></td>`).join('')}</tr>`).join('')}</tbody></table></div></div></div>`;
    el.querySelector('[data-frm]').onchange = (e) => { st.frm = e.target.value; load(); };
    el.querySelectorAll('[data-shift]').forEach((b) => b.onclick = () => { st.frm = addDays(st.frm, +b.dataset.shift); load(); });
  };
  await load();
  return { refresh: load, modules: ['bookings'] };
}
