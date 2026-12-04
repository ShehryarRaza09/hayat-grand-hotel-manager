// Dashboard, Front Desk and the guest folio (bill) screen.
import { S, api, esc, money, num, fdate, fdt, badge, icon, modal, toast, fail, confirmBox, can, today, addDays, initials } from '../core.js';
import { table, lineChart, barChart, barList, ring, refOptions, readForm, sparkline, segmentBar, countUp } from '../ui.js';

export const ROOM_COLORS = {
  available: 'var(--st-available)', occupied: 'var(--st-occupied)', reserved: 'var(--st-reserved)', dirty: 'var(--st-dirty)',
  unprepared: 'var(--st-unprepared)', prepared: 'var(--st-prepared)', checkout: 'var(--st-checkout)', closing: 'var(--st-closing)',
};
const ROOM_LABEL = { available: 'Available', occupied: 'Occupied', reserved: 'Reserved', dirty: 'Dirty', unprepared: 'Un Prepared', prepared: 'Prepared', checkout: 'Checkout', closing: 'Closing' };

// =================================================================== DASHBOARD
const PERIOD_LABEL = { today: 'Today', '7d': '7 days', '30d': '30 days', month: 'This month' };
const KPI_DEF = {
  occupancy: { label: 'Occupancy', icon: 'bed', color: 'var(--series-1)', fmt: (v) => `${(+v).toFixed(1)}%`, pts: true, hint: 'Room nights sold ÷ rooms available' },
  adr: { label: 'Avg daily rate (ADR)', icon: 'cash', color: 'var(--series-6)', fmt: (v) => money(v), hint: 'Room revenue ÷ room nights sold' },
  revpar: { label: 'RevPAR', icon: 'chart', color: 'var(--series-3)', fmt: (v) => money(v), hint: 'Room revenue per available room' },
  room_rev: { label: 'Room revenue', icon: 'bed', color: 'var(--series-1)', fmt: (v) => money(v), hint: 'Earned from stays in the period' },
  restaurant: { label: 'Restaurant sales', icon: 'utensils', color: 'var(--series-2)', fmt: (v) => money(v), hint: 'All POS sales' },
  collected: { label: 'Cash collected', icon: 'wallet', color: 'var(--series-3)', fmt: (v) => money(v), hint: 'Payments received (all methods)' },
  nights: { label: 'Room nights sold', icon: 'calendar', color: 'var(--series-1)', fmt: (v) => num(v), hint: 'Occupied room × night' },
  bookings: { label: 'New bookings', icon: 'plus', color: 'var(--series-6)', fmt: (v) => num(v), hint: 'Created in the period' },
};
const FEED_ICON = { booking: ['calendar', 'var(--series-1)'], checkin: ['login', 'var(--good)'], checkout: ['door', 'var(--st-checkout)'],
  payment: ['cash', 'var(--series-3)'], sale: ['utensils', 'var(--series-2)'], purchase: ['cart', 'var(--series-6)'] };

function ago(s) {
  const m = Math.round((Date.now() - new Date(s.replace(' ', 'T'))) / 60000);
  if (m < 1) return 'just now'; if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60); if (h < 24) return `${h} h ago`;
  return fdate(s);
}

export async function dashboard(el) {
  const st = { period: localStorage.getItem('hm_period') || '30d', chart: 'revenue', board: 'arrivals', lastFeed: null };
  let d;
  const kcard = (key, k) => {
    const def = KPI_DEF[key];
    let chg = '<span class="chg flat">—</span>';
    if (k.prev) {
      const diff = def.pts ? k.value - k.prev : (k.value - k.prev) / k.prev * 100;
      const cls = Math.abs(diff) < 0.5 ? 'flat' : diff > 0 ? 'up' : 'down';
      chg = `<span class="chg ${cls}">${cls === 'up' ? '▲' : cls === 'down' ? '▼' : ''} ${Math.abs(diff).toFixed(def.pts ? 1 : 0)}${def.pts ? ' pts' : '%'}</span>`;
    } else if (k.value) chg = '<span class="chg up">new</span>';
    return `<div class="card kc" title="${esc(def.hint)}"><div class="top"><span class="ic">${icon(def.icon)}</span>${def.label}</div>
      <div class="row2"><div><div class="v" data-count="${k.value}" data-fmt="${key}">${def.fmt(k.value)}</div>${chg}<div class="vs">vs ${def.fmt(k.prev)} previous ${PERIOD_LABEL[st.period].toLowerCase()}</div></div>
      ${sparkline(k.series, def.color)}</div></div>`;
  };

  const render = () => {
    const s = d.stats, fin = d.finance, hour = new Date().getHours();
    const pill = (href, label, n, warn) => n ? `<a href="${href}" class="${warn ? 'warn' : ''}">${label} <b>${n}</b></a>` : '';
    const quick = [
      ['#/bookings/new', 'calendar', 'New Booking', '#6366f1', '#4f46e5', 'bookings'], ['#/bookings/history', 'history', 'Booking History', '#0ea5a4', '#0b8584', 'bookings'],
      ['#/bookings/current', 'users', 'Current Guest', '#f59e0b', '#d97706', 'bookings'], ['#/bookings/checkouts', 'door', 'Checkout Guest', '#ef4444', '#dc2626', 'bookings'],
      ['#/bookings/availability', 'bed', 'Availability Check', '#3b82f6', '#2563eb', 'bookings'], ['#/r/menu_items', 'utensils', 'Menu List', '#a855f7', '#7e22ce', 'restaurant'],
      ['#/accounts/transactions', 'wallet', 'Transaction History', '#10b981', '#059669', 'accounts'], ['#/r/customers', 'contact', 'Customer List', '#ec4899', '#db2777', 'crm'],
    ].filter((q) => can(q[5]));
    const kpiKeys = fin ? ['occupancy', 'adr', 'revpar', 'collected', 'room_rev', 'restaurant', 'nights', 'bookings'] : ['occupancy', 'nights', 'bookings'];
    const chartTabs = fin ? [['revenue', 'Revenue earned'], ['collected', 'Cash collected'], ['occupancy', 'Occupancy']] : [['occupancy', 'Occupancy'], ['nights', 'Room nights']];
    if (!chartTabs.find((t) => t[0] === st.chart)) st.chart = chartTabs[0][0];
    const counts = {};
    d.room_map.forEach((r) => { counts[r.live] = (counts[r.live] || 0) + 1; });

    el.innerHTML = `<div class="stack">
      <div class="cmd"><div style="position:relative;z-index:1">
          <div class="small" style="color:#c8cdfb;font-weight:600;letter-spacing:.04em">${esc(new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).toUpperCase())}</div>
          <h2 style="margin-top:6px">Good ${hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : 'evening'}, ${esc(S.me.full_name.split(' ')[0])} 👋</h2>
          <p>${s.current_guests} guest booking${s.current_guests === 1 ? '' : 's'} in house · ${s.upcoming} upcoming reservation${s.upcoming === 1 ? '' : 's'}${fin && d.dues.count ? ` · ${money(d.dues.total)} outstanding` : ''}</p>
          <div class="pills">${pill('#/frontdesk', `${icon('login')} Arrivals due`, s.arrivals_today)}${pill('#/frontdesk', `${icon('door')} Departures due`, s.departures_today)}
            ${pill('#/frontdesk', `${icon('alert')} Rooms to clean`, s.dirty_rooms, true)}${pill('#/inventory', `${icon('box')} Low stock`, s.low_stock, true)}
            ${pill('#/purchase/pending', `${icon('cart')} Pending orders`, s.pending_po)}${fin ? pill('#/bookings/current', `${icon('cash')} Unpaid bills`, d.dues.count, true) : ''}
            ${!(s.arrivals_today || s.departures_today || s.dirty_rooms || s.low_stock || s.pending_po) ? `<a href="#/frontdesk">${icon('check')} All clear — open front desk</a>` : ''}</div></div>
        <div class="gauge">${ringWhite(s.occupancy_now)}<dl><div><dt>Occupied now</dt><dd>${s.rooms_occupied} / ${s.rooms_total} rooms</dd></div>
          <div><dt>Average stay</dt><dd>${s.avg_stay || '—'} nights</dd></div>${fin ? `<div><dt>Collected (${PERIOD_LABEL[st.period].toLowerCase()})</dt><dd>${money(d.kpis.collected.value)}</dd></div>` : `<div><dt>Restaurant orders</dt><dd>${num(s.orders)}</dd></div>`}</dl></div></div>

      <div class="quick">${quick.map((q) => `<a href="${q[0]}"><span class="qi" style="--c1:${q[3]};--c2:${q[4]}">${icon(q[1])}</span><span>${q[2]}</span></a>`).join('')}</div>

      <div class="dash-head"><div><h3 style="font-size:17px">Performance</h3><div class="small muted">${fdate(d.period.from)} – ${fdate(d.period.to)} · compared with ${fdate(d.period.prev_from)} – ${fdate(d.period.prev_to)}</div></div>
        <div class="tabs" data-periods>${Object.entries(PERIOD_LABEL).map(([k, l]) => `<button class="${st.period === k ? 'on' : ''}" data-p="${k}">${l}</button>`).join('')}</div></div>
      <div class="kpis">${kpiKeys.map((k) => kcard(k, d.kpis[k])).join('')}${fin ? '' : `<div class="card kc"><div class="top"><span class="ic">${icon('clock')}</span>Average stay</div><div class="v">${s.avg_stay || 0} nights</div><div class="vs">bookings starting in the period</div></div>`}</div>

      <div class="grid g-3-2">
        <div class="card"><div class="card-h"><div><h3>Trend</h3><div class="sub">${d.trend.length} days, per day</div></div>
          <div class="right"><div class="tabs" data-charts>${chartTabs.map(([k, l]) => `<button class="${st.chart === k ? 'on' : ''}" data-c="${k}">${l}</button>`).join('')}</div></div></div>
          <div class="card-b"><div class="legend" data-legend style="margin-bottom:8px"></div><div data-trend></div></div></div>
        <div class="card"><div class="card-h"><div><h3>Next 14 days</h3><div class="sub">Rooms booked per night</div></div>
          <div class="right legend"><span><i style="background:var(--series-1)"></i>In house</span><span><i style="background:var(--series-3)"></i>Reserved</span></div></div>
          <div class="card-b"><div data-fc></div><div class="chart-legend-note">${d.stats.rooms_total} sellable rooms</div></div></div>
      </div>

      <div class="grid g-1-1-1">
        <div class="card"><div class="card-h"><h3>Live room map</h3><a class="right small" href="#/frontdesk">Front desk →</a></div><div class="card-b">
          <div class="mini-map">${d.room_map.map((r) => `<a href="#/frontdesk" style="--c:${ROOM_COLORS[r.live]}" class="${r.live === 'prepared' ? 'light' : ''}" title="Room ${esc(r.number)} · ${ROOM_LABEL[r.live]}${r.guest ? ' · ' + esc(r.guest) : ''}">${esc(r.number === 'Office' ? 'OFF' : r.number)}<small>${esc(r.guest ? r.guest.split(' ')[0] : ROOM_LABEL[r.live])}</small></a>`).join('')}</div>
          <div class="map-legend">${Object.entries(counts).map(([k, n]) => `<span><i style="background:${ROOM_COLORS[k]}"></i>${ROOM_LABEL[k]} ${n}</span>`).join('')}</div></div></div>
        <div class="card"><div class="card-h"><h3>Booking sources</h3><span class="sub">${PERIOD_LABEL[st.period].toLowerCase()}</span></div><div class="card-b">${segmentBar(d.sources.map((x) => ({ label: x.label, value: x.n })), (v) => num(v))}</div></div>
        ${fin ? `<div class="card"><div class="card-h"><h3>Payment mix</h3><span class="sub">${PERIOD_LABEL[st.period].toLowerCase()}</span></div><div class="card-b">${segmentBar(d.payment_methods.map((x) => ({ label: x.label, value: x.n })), (v) => money(v))}
            <div class="row" style="margin-top:14px;justify-content:space-between"><span class="small muted">Expenses in period</span><b>${money(d.expenses)}</b></div></div></div>`
          : `<div class="card"><div class="card-h"><h3>Top menu items</h3><span class="sub">qty sold</span></div><div class="card-b">${barList(d.top_menu.map((m) => ({ label: m.name, value: m.qty })), num, 'var(--series-2)')}</div></div>`}
      </div>

      <div class="grid g-3-2">
        <div class="stack"><div class="card"><div class="card-h"><h3>Today at the desk</h3><div class="right"><div class="tabs" data-board>
            ${[['arrivals', `Arrivals (${d.board.arrivals.length})`], ['departures', `Departures (${d.board.departures.length})`], ['upcoming', 'Upcoming']].map(([k, l]) => `<button class="${st.board === k ? 'on' : ''}" data-b="${k}">${l}</button>`).join('')}</div></div></div>
          <div class="card-b" data-boardbody></div></div>
        ${fin ? `<div class="card"><div class="card-h"><h3>Outstanding bills</h3><span class="right sub">${d.dues.count} guest${d.dues.count === 1 ? '' : 's'}</span></div><div class="card-b">
            <div class="dues-total"><b>${money(d.dues.total)}</b><span class="muted small">not yet collected</span></div>
            ${d.dues.items.map((x) => `<div class="board-row"><span class="avatar">${initials(x.customer_name)}</span><div style="min-width:0"><b>${esc(x.customer_name)}</b><div class="meta">Room ${esc(x.rooms || '—')} · ${x.status === 'checked_in' ? 'in house' : 'checked out ' + fdate(x.check_out)}</div></div>
              <a class="btn sm" style="margin-left:auto" href="#/booking/${x.id}">${money(x.due)}</a></div>`).join('') || '<div class="muted">Everything is paid 🎉</div>'}</div></div>` : ''}</div>
        <div class="card"><div class="card-h"><h3>Live activity</h3><span class="right badge good">live</span></div><div class="card-b feed" style="max-height:var(--feed-h,640px);overflow:auto">
          ${d.feed.map((f, i) => { const [ic, c] = FEED_ICON[f.kind] || ['list', 'var(--text-3)']; return `<div class="${st.lastFeed && f.at > st.lastFeed ? 'new' : ''}"><span class="fi" style="background:${c}">${icon(ic)}</span><div><b>${esc(f.text)}</b><small>${ago(f.at)}${f.who ? ' · ' + esc(f.who) : ''}</small></div>${f.amount != null ? `<span class="amt">${money(f.amount)}</span>` : '<span></span>'}</div>`; }).join('') || '<div class="muted">No activity yet</div>'}</div></div>
      </div>

      <div class="card"><div class="card-h"><h3>Last orders</h3><div class="right"><a class="btn sm" href="#/bookings/history">${icon('eye')} View all orders</a></div></div>
          ${table([
            { label: 'Order ID', render: (r) => `<a href="#/booking/${r.id}">#${esc(r.order_no)}</a>` }, { label: 'Date', render: (r) => `<span class="muted">${fdt(r.created_at)}</span>` },
            { label: 'Check-in', render: (r) => fdate(r.check_in) }, { label: 'Check-out', render: (r) => fdate(r.check_out) },
            { label: 'Customer', render: (r) => `<div class="row" style="flex-wrap:nowrap"><span class="avatar" style="width:26px;height:26px;font-size:10px">${initials(r.customer_name)}</span>${esc(r.customer_name)}</div>` },
            { label: 'Room', key: 'rooms' }, { label: 'Status', render: (r) => badge(r.status) },
            ...(fin ? [{ label: 'Price', num: true, render: (r) => money(r.price) }] : [])], d.last_orders, { rowAttr: (r) => `class="click" data-go="#/booking/${r.id}"` })}</div>
    </div>`;

    countUp(el, Object.fromEntries(Object.entries(KPI_DEF).map(([k, v]) => [k, v.fmt])));
    drawTrend(); drawBoard();
    const md = (x) => new Date(x + 'T00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric' });
    barChart(el.querySelector('[data-fc]'), { labels: d.forecast.map((f) => md(f.day)), height: 220, fmt: (v) => `${num(v)} rooms`, series: [
      { name: 'In house', color: 'var(--series-1)', values: d.forecast.map((f) => f.in_house) }, { name: 'Reserved', color: 'var(--series-3)', values: d.forecast.map((f) => f.reserved) }] });
    st.lastFeed = d.feed[0]?.at || st.lastFeed;
  };

  const drawTrend = () => {
    const box = el.querySelector('[data-trend]'), lg = el.querySelector('[data-legend]');
    const labels = d.trend.map((t) => t.day.slice(8, 10) + '/' + t.day.slice(5, 7));
    if (st.chart === 'revenue') {
      lg.innerHTML = '<span><i style="background:var(--series-1)"></i>Rooms</span><span><i style="background:var(--series-2)"></i>Restaurant</span>';
      barChart(box, { labels, fmt: (v) => money(v), series: [{ name: 'Rooms', color: 'var(--series-1)', values: d.trend.map((t) => t.rooms) }, { name: 'Restaurant', color: 'var(--series-2)', values: d.trend.map((t) => t.restaurant) }] });
    } else if (st.chart === 'collected') {
      lg.innerHTML = '';
      lineChart(box, { labels, fmt: (v) => money(v), series: [{ name: 'Collected', color: 'var(--series-3)', values: d.trend.map((t) => t.collected) }] });
    } else if (st.chart === 'nights') {
      lg.innerHTML = '';
      barChart(box, { labels, fmt: (v) => `${num(v)} rooms`, series: [{ name: 'Room nights', color: 'var(--series-1)', values: d.trend.map((t) => t.nights) }] });
    } else {
      lg.innerHTML = '';
      lineChart(box, { labels, yMax: 100, fmt: (v) => `${v}%`, series: [{ name: 'Occupancy', color: 'var(--series-1)', values: d.trend.map((t) => t.occupancy) }] });
    }
  };

  const drawBoard = () => {
    const list = d.board[st.board];
    el.querySelector('[data-boardbody]').innerHTML = list.length ? list.map((b) => `<div class="board-row"><span class="avatar">${initials(b.customer_name)}</span>
      <div style="min-width:0"><b>${esc(b.customer_name)}</b><div class="meta">Room ${esc(b.rooms || '—')} · ${fdate(b.check_in)} → ${fdate(b.check_out)}${b.customer_phone ? ' · ' + esc(b.customer_phone) : ''}</div></div>
      <span style="margin-left:auto" class="row">${badge(b.status)}<a class="btn sm" href="#/booking/${b.id}">${st.board === 'departures' ? 'Check out' : st.board === 'arrivals' ? 'Check in' : 'Open'}</a></span></div>`).join('')
      : `<div class="empty" style="padding:28px">${icon('check')}<div>${st.board === 'arrivals' ? 'No arrivals waiting' : st.board === 'departures' ? 'No departures due' : 'No upcoming reservations'}</div></div>`;
  };

  const load = async () => {
    d = await api('/dashboard', { query: { period: st.period } });
    if (!st.boardPicked && !d.board[st.board].length) st.board = ['arrivals', 'departures', 'upcoming'].find((k) => d.board[k].length) || 'arrivals';
    render();
  };
  el.addEventListener('click', (e) => {
    const p = e.target.closest('[data-p]'), c = e.target.closest('[data-c]'), b = e.target.closest('[data-b]'), r = e.target.closest('[data-go]');
    if (p) { st.period = p.dataset.p; localStorage.setItem('hm_period', st.period); load(); }
    if (c) { st.chart = c.dataset.c; el.querySelectorAll('[data-c]').forEach((x) => x.classList.toggle('on', x === c)); drawTrend(); }
    if (b) { st.board = b.dataset.b; st.boardPicked = true; el.querySelectorAll('[data-b]').forEach((x) => x.classList.toggle('on', x === b)); drawBoard(); }
    if (r && !e.target.closest('a')) location.hash = r.dataset.go;
  });
  await load();
  return { refresh: load, modules: ['bookings', 'frontdesk', 'restaurant', 'accounts', 'rooms', 'purchase'] };
}

function ringWhite(pct) {
  const r = 46, c = 2 * Math.PI * r, off = c * (1 - Math.min(100, pct) / 100);
  return `<div class="ring" style="width:118px;height:118px"><svg viewBox="0 0 110 110" width="118" height="118">
    <circle cx="55" cy="55" r="${r}" fill="none" stroke="rgba(255,255,255,.18)" stroke-width="10"/>
    <circle cx="55" cy="55" r="${r}" fill="none" stroke="#fff" stroke-width="10" stroke-linecap="round" stroke-dasharray="${c}" stroke-dashoffset="${off}" transform="rotate(-90 55 55)"/></svg>
    <b>${pct}%</b></div>`;
}

// =================================================================== FRONT DESK
export async function frontdesk(el) {
  const st = { date: today(), selected: new Set(), filter: '', focus: null };
  const edit = can('frontdesk', true);
  el.innerHTML = `<div class="stack">
    <div class="card"><div class="card-b row">
      <div class="field"><label>Date</label><input class="input" type="date" data-date value="${st.date}"></div>
      <div class="field"><label>&nbsp;</label><button class="btn" data-today>${icon('refresh')} Today</button></div>
      <div class="spacer"></div>
      <div class="small muted" style="max-width:420px">Click a free room to select it for a new booking. Click an occupied or reserved room to open the guest's bill.</div>
    </div></div>
    <div class="status-strip" data-strip></div>
    <div class="grid g-2-1" style="align-items:start">
      <div class="card"><div class="card-h"><h3>Rooms</h3><span class="sub" data-sel></span><div class="right"><button class="btn sm" data-clear>Clear selection</button></div></div><div class="card-b"><div class="rooms" data-rooms></div></div></div>
      <div data-side></div>
    </div></div>`;
  const $ = (s) => el.querySelector(s);
  let data;
  const load = async () => {
    data = await api('/frontdesk', { query: { date: st.date } });
    $('[data-strip]').innerHTML = Object.keys(ROOM_LABEL).map((k) => `<div class="sb ${st.filter === k ? 'on' : ''}" style="--c:${ROOM_COLORS[k]}" data-f="${k}"><i></i><div><b>${data.counts[k] || 0}</b><span>${ROOM_LABEL[k]}</span></div></div>`).join('');
    $('[data-rooms]').innerHTML = data.rooms.filter((r) => !st.filter || r.live_status === st.filter).map((r) => `
      <div class="room ${r.live_status === 'prepared' ? 'light' : ''} ${st.selected.has(r.id) || st.focus === r.id ? 'sel' : ''}" style="--c:${ROOM_COLORS[r.live_status]}" data-room="${r.id}">
        <span class="st">${ROOM_LABEL[r.live_status]}</span><span class="no">${esc(r.number)}</span><span class="ty">${esc(r.type_name || '')}${r.rate ? ' · ' + money(r.rate) : ''}</span>
        <span class="gu">${r.booking ? esc(r.booking.guest) : st.selected.has(r.id) ? '✓ Selected' : ''}</span></div>`).join('') || '<div class="empty">No rooms with this status</div>';
    $('[data-sel]').textContent = st.selected.size ? `${st.selected.size} selected` : '';
    if (st.focus) { const r = data.rooms.find((x) => x.id === st.focus); r && r.booking ? folioPanel(r.booking.id) : sideBooking(); } else sideBooking();
  };
  const sideBooking = () => {
    const rooms = data.rooms.filter((r) => st.selected.has(r.id));
    const running = data.running;
    $('[data-side]').innerHTML = `<div class="card"><div class="card-h"><h3>${rooms.length ? 'New booking' : 'Running bookings'}</h3></div><div class="card-b stack">
      ${rooms.length ? bookingForm(rooms, st.date) : `<div class="field"><label>Running booking</label><select class="input" data-run><option value="">— Select —</option>
        ${running.map((b) => `<option value="${b.id}">${esc(b.rooms || '')} · ${esc(b.customer_name)} (${b.status === 'checked_in' ? 'in house' : 'reserved ' + fdate(b.check_in)})</option>`).join('')}</select></div>
        <div class="muted small">Select a free room on the left to start a new booking${edit ? '' : ' (view only for your role)'}.</div>
        <div class="list-rows">${running.slice(0, 8).map((b) => `<div><span class="avatar">${initials(b.customer_name)}</span><div><b>${esc(b.customer_name)}</b><div class="small muted">Room ${esc(b.rooms)} · ${fdate(b.check_in)} → ${fdate(b.check_out)}</div></div><span style="margin-left:auto">${badge(b.status)}</span></div>`).join('')}</div>`}
    </div></div>`;
    $('[data-run]')?.addEventListener('change', (e) => e.target.value && folioPanel(+e.target.value));
    if (rooms.length) wireBookingForm($('[data-side]'), rooms, async (res) => {
      st.selected.clear(); st.focus = rooms[0].id; toast(`Booking ${res.order_no} created`, 'good');
      await load();
      if (!data.rooms.find((x) => x.id === st.focus)?.booking) folioPanel(res.id);  // future reservation: open its bill directly
    });
  };
  const folioPanel = async (id) => {
    $('[data-side]').innerHTML = '<div class="card"><div class="spin"></div></div>';
    await folio($('[data-side]'), id, { compact: true, onChange: load, onClose: () => { st.focus = null; sideBooking(); load(); } });
  };
  el.addEventListener('click', async (e) => {
    const room = e.target.closest('[data-room]'), f = e.target.closest('[data-f]');
    if (f) { st.filter = st.filter === f.dataset.f ? '' : f.dataset.f; load(); }
    if (e.target.closest('[data-clear]')) { st.selected.clear(); st.focus = null; load(); }
    if (e.target.closest('[data-today]')) { st.date = today(); $('[data-date]').value = st.date; load(); }
    if (room) {
      const r = data.rooms.find((x) => x.id === +room.dataset.room);
      if (r.booking) { st.selected.clear(); st.focus = r.id; load(); return; }
      if (['available', 'prepared', 'unprepared'].includes(r.live_status) && edit) {
        st.focus = null; st.selected.has(r.id) ? st.selected.delete(r.id) : st.selected.add(r.id); load();
      } else if (edit) housekeeping(r, load);
    }
  });
  $('[data-date]').onchange = (e) => { st.date = e.target.value; load(); };
  await load();
  return { refresh: load, modules: ['frontdesk', 'bookings'] };
}

function housekeeping(room, after) {
  modal({ title: `Room ${room.number} — housekeeping`, body: `<p class="muted" style="margin-top:0">Current status: <b>${ROOM_LABEL[room.live_status]}</b>. Set the new status:</p>
    <div class="row">${['available', 'prepared', 'unprepared', 'dirty', 'closing'].map((s) => `<button class="btn" data-s="${s}" style="border-left:4px solid ${ROOM_COLORS[s]}">${ROOM_LABEL[s]}</button>`).join('')}</div>`,
  onOpen: (ov, close) => ov.querySelectorAll('[data-s]').forEach((b) => b.onclick = async () => {
    try { await api(`/rooms/${room.id}/status`, { method: 'PUT', body: { status: b.dataset.s } }); close(); toast(`Room ${room.number} is now ${ROOM_LABEL[b.dataset.s]}`, 'good'); after(); } catch (e) { fail(e); }
  }) });
}

// ------------------------------------------------------------------ booking form (shared by front desk & New Booking)
export function bookingForm(rooms, date = today()) {
  return `<form data-bf class="stack">
    <div class="row">${rooms.map((r) => `<span class="badge info plain">Room ${esc(r.number)} · ${esc(r.type_name || '')}</span>`).join('')}</div>
    <div class="form-grid" style="grid-template-columns:1fr 1fr">
      <div class="field"><label>Check-in *</label><input class="input" type="date" name="check_in" value="${date}" required></div>
      <div class="field"><label>Check-out *</label><input class="input" type="date" name="check_out" value="${addDays(date, 1)}" required></div>
      ${rooms.map((r) => `<div class="field"><label>Rate · Room ${esc(r.number)}</label><input class="input" type="number" name="rate_${r.id}" value="${r.rate || 0}"></div>`).join('')}
      <div class="field"><label>Discount %</label><input class="input" type="number" name="discount_pct" value="0" min="0" max="100"></div>
      <div class="field"><label>Tax / GST %</label><input class="input" type="number" name="tax_pct" value="${esc(S.settings.default_tax || 0)}" min="0"></div>
    </div>
    <h4 style="font-size:13px">Guest</h4>
    <div class="field"><label>Find returning guest</label><input class="input" data-find placeholder="Type name or phone…" list="guest-list"><datalist id="guest-list"></datalist><input type="hidden" name="customer_id"></div>
    <div class="form-grid" style="grid-template-columns:1fr 1fr">
      <div class="field"><label>Name *</label><input class="input" name="name" required></div>
      <div class="field"><label>Contact no.</label><input class="input" name="phone" type="tel"></div>
      <div class="field"><label>Address / City</label><input class="input" name="address"></div>
      <div class="field"><label>NID / CNIC</label><input class="input" name="cnic" placeholder="12345-1234567-1"></div>
      <div class="field"><label>Adults</label><input class="input" type="number" name="adults" value="1" min="1"></div>
      <div class="field"><label>Source</label><select class="input" name="source"><option>Walk-in</option><option>Phone</option><option>Booking.com</option><option>Corporate</option><option>Other</option></select></div>
      <div class="field"><label>Advance payment</label><input class="input" type="number" name="advance" value="0" min="0"></div>
      <div class="field"><label>Method</label><select class="input" name="method"><option value="cash">Cash</option><option value="card">Card</option><option value="bank">Bank transfer</option><option value="cheque">Cheque</option></select></div>
    </div>
    <div class="field"><label>Notes</label><input class="input" name="notes"></div>
    <div class="folio-sum card-b" style="background:var(--surface-2);border-radius:12px" data-est></div>
    <div class="row"><button class="btn" type="submit" data-mode="reserved">${icon('calendar')} Reserve</button><button class="btn primary" type="submit" data-mode="checked_in" style="flex:1;justify-content:center">${icon('login')} Book &amp; check in</button></div>
  </form>`;
}

export function wireBookingForm(root, rooms, onDone) {
  const form = root.querySelector('[data-bf]');
  const est = () => {
    const f = readForm(form);
    const n = Math.max(1, Math.round((new Date(f.check_out) - new Date(f.check_in)) / 864e5) || 1);
    const sub = rooms.reduce((a, r) => a + (+f['rate_' + r.id] || 0) * n, 0);
    const disc = sub * (+f.discount_pct || 0) / 100, tax = (sub - disc) * (+f.tax_pct || 0) / 100;
    form.querySelector('[data-est]').innerHTML = `<div><span>${n} night${n > 1 ? 's' : ''} × ${rooms.length} room${rooms.length > 1 ? 's' : ''}</span><span>${money(sub)}</span></div>
      ${disc ? `<div><span>Discount</span><span>− ${money(disc)}</span></div>` : ''}${tax ? `<div><span>Tax</span><span>${money(tax)}</span></div>` : ''}
      <div class="big"><span>Estimated total</span><span>${money(sub - disc + tax)}</span></div>`;
  };
  form.addEventListener('input', est); est();
  let mode = 'checked_in';
  form.querySelectorAll('[data-mode]').forEach((b) => b.onclick = () => { mode = b.dataset.mode; });
  const find = form.querySelector('[data-find]');
  let found = [];
  find.addEventListener('input', async () => {
    const q = find.value.trim();
    const hit = found.find((c) => `${c.name} · ${c.phone || ''}` === q);
    if (hit) {
      form.customer_id.value = hit.id; form.name.value = hit.name; form.phone.value = hit.phone || ''; form.address.value = hit.address || '';
      form.cnic.value = hit.cnic || ''; return;
    }
    if (q.length < 2 || !can('crm')) return;
    found = (await api('/r/customers', { query: { q, size: 8 } }).catch(() => ({ items: [] }))).items;
    form.querySelector('#guest-list').innerHTML = found.map((c) => `<option value="${esc(c.name)} · ${esc(c.phone || '')}">`).join('');
  });
  form.name.addEventListener('input', () => { form.customer_id.value = ''; });
  form.onsubmit = async (e) => {
    e.preventDefault();
    const f = readForm(form);
    try {
      const res = await api('/bookings', { method: 'POST', body: {
        check_in: f.check_in, check_out: f.check_out, status: mode, discount_pct: f.discount_pct, tax_pct: f.tax_pct,
        rooms: rooms.map((r) => ({ room_id: r.id, rate: f['rate_' + r.id] })), adults: f.adults, source: f.source, notes: f.notes,
        advance: f.advance, method: f.method,
        customer: { id: f.customer_id || null, name: f.name, phone: f.phone, address: f.address, cnic: f.cnic },
      } });
      onDone(res);
    } catch (err) { fail(err); }
  };
}

// =================================================================== FOLIO (guest bill)
export async function folio(root, id, { compact = false, onChange, onClose } = {}) {
  const edit = can('frontdesk', true);
  const render = async () => {
    const b = await api(`/bookings/${id}`);
    const t = b.totals, c = b.customer;
    const active = ['reserved', 'checked_in'].includes(b.status);
    root.innerHTML = `<div class="card">
      <div class="card-h"><div><h3>#${esc(b.order_no)}</h3><div class="sub">Created ${fdt(b.created_at)} · ${esc(b.source || '')}</div></div>
        <div class="right">${badge(b.status)}${onClose ? `<button class="icon-btn" data-close>${icon('x')}</button>` : ''}</div></div>
      <div class="card-b stack">
        <div class="row" style="align-items:flex-start;flex-wrap:nowrap"><span class="avatar" style="width:44px;height:44px;font-size:15px">${initials(c.name)}</span>
          <dl class="kv" style="flex:1;margin:0;grid-template-columns:${compact ? '90px' : '120px'} 1fr">
            <dt>Guest</dt><dd>${esc(c.name)}</dd><dt>Contact</dt><dd>${esc(c.phone || '—')}</dd><dt>Address</dt><dd>${esc(c.address || '—')}</dd>
            <dt>NID / CNIC</dt><dd>${esc(c.cnic || '—')}</dd><dt>Stay</dt><dd>${fdate(b.check_in)} → ${fdate(b.check_out)}</dd>
            ${b.actual_check_in ? `<dt>Checked in</dt><dd>${fdt(b.actual_check_in)}</dd>` : ''}${b.actual_check_out ? `<dt>Checked out</dt><dd>${fdt(b.actual_check_out)}</dd>` : ''}
          </dl></div>
        ${table([{ label: 'Type', render: (i) => `<span class="badge plain">${i.kind}</span>` }, { label: 'Title', key: 'title' }, { label: 'Qty', num: true, render: (i) => num(i.qty) },
          { label: 'Price', num: true, render: (i) => money(i.price, false) }, ...(compact ? [] : [{ label: 'Disc %', num: true, key: 'discount_pct' }, { label: 'Tax %', num: true, key: 'tax_pct' }]),
          { label: 'Total', num: true, render: (i) => money(i.total, false) },
          { label: '', cls: 'actions', render: (i) => edit && active && i.kind !== 'room' ? `<button class="btn sm ghost danger" data-rm="${i.id}">${icon('trash')}</button>` : '' }], b.items)}
        <div class="folio-sum">
          <div><span>Room rent</span><span>${money(t.room_rent)}</span></div>
          <div><span>Services</span><span>${money(t.service)}</span></div><div><span>Restaurant</span><span>${money(t.restaurant)}</span></div>
          ${t.tax ? `<div><span>Tax</span><span>${money(t.tax)}</span></div>` : ''}${t.discount ? `<div class="muted"><span>Discount given</span><span>${money(t.discount)}</span></div>` : ''}
          <div class="big"><span>Total bill</span><span>${money(t.total)}</span></div><div><span>Paid</span><span>${money(t.paid)}</span></div>
          <div class="due-pill ${t.due <= 0.5 ? 'ok' : ''}"><span>${t.due <= 0.5 ? 'Fully paid' : 'Due balance'}</span><span>${money(Math.max(0, t.due))}</span></div>
        </div>
        ${b.payments.length ? `<details><summary class="small muted" style="cursor:pointer">${b.payments.length} payment(s)</summary>${table([{ label: 'Date', render: (p) => fdt(p.created_at) }, { label: 'Method', key: 'method' }, { label: 'By', key: 'received_by_name' }, { label: 'Amount', num: true, render: (p) => money(p.amount) }], b.payments)}</details>` : ''}
        <div class="row">
          ${edit && b.status === 'reserved' ? `<button class="btn good" data-a="checkin">${icon('login')} Check in</button>` : ''}
          ${edit && active ? `<button class="btn primary" data-a="pay">${icon('cash')} Collect payment</button><button class="btn" data-a="service">${icon('plus')} Add service</button>
            <button class="btn" data-a="room">${icon('bed')} Room change</button><button class="btn" data-a="extend">${icon('calendar')} Change dates</button>` : ''}
          ${edit && b.status === 'checked_in' ? `<button class="btn danger" data-a="checkout">${icon('door')} Check out</button>` : ''}
          ${edit && b.status === 'reserved' ? `<button class="btn danger" data-a="cancel">${icon('x')} Cancel</button>` : ''}
          <button class="btn" data-a="print">${icon('print')} Print bill</button>
          ${compact ? `<a class="btn ghost" href="#/booking/${b.id}">Open full page →</a>` : ''}
        </div>
      </div></div>`;
    root.querySelector('[data-close]')?.addEventListener('click', onClose);
    root.querySelectorAll('[data-rm]').forEach((x) => x.onclick = async () => {
      if (!await confirmBox('Remove this charge from the bill?', { ok: 'Remove', danger: true })) return;
      try { await api(`/bookings/${id}/items/${x.dataset.rm}`, { method: 'DELETE' }); changed(); } catch (e) { fail(e); }
    });
    root.querySelectorAll('[data-a]').forEach((x) => x.onclick = () => actions[x.dataset.a](b));
  };
  const changed = async () => { await render(); onChange && onChange(); };
  const actions = {
    checkin: async (b) => { try { await api(`/bookings/${id}/checkin`, { method: 'POST' }); toast('Guest checked in', 'good'); changed(); } catch (e) { fail(e); } },
    cancel: async () => { if (await confirmBox('Cancel this reservation?', { ok: 'Cancel booking', danger: true })) { try { await api(`/bookings/${id}/cancel`, { method: 'POST' }); changed(); } catch (e) { fail(e); } } },
    checkout: async (b) => {
      const due = b.totals.due;
      if (due > 0.5 && !await confirmBox(`<b>${money(due)}</b> is still due. Check out anyway? (The balance stays on record as due.)`, { ok: 'Check out with balance', danger: true })) return;
      try { await api(`/bookings/${id}/checkout`, { method: 'POST', body: { force: due > 0.5 } }); toast('Checked out — room marked dirty', 'good'); changed(); } catch (e) { fail(e); }
    },
    pay: (b) => modal({ title: 'Collect payment', body: `<form class="form-grid" style="grid-template-columns:1fr 1fr">
        <div class="field"><label>Amount *</label><input class="input" type="number" name="amount" value="${Math.max(0, Math.round(b.totals.due))}" required min="1"></div>
        <div class="field"><label>Method</label><select class="input" name="method"><option value="cash">Cash</option><option value="card">Card</option><option value="bank">Bank transfer</option><option value="cheque">Cheque</option></select></div>
        <div class="field full"><label>Reference (cheque / card slip no.)</label><input class="input" name="reference"></div></form>`,
      actions: [{ label: 'Cancel' }, { label: 'Collect', cls: 'primary', onClick: async (close, ov) => {
        await api(`/bookings/${id}/payments`, { method: 'POST', body: readForm(ov.querySelector('form')) }); close(); toast('Payment recorded', 'good'); changed(); } }] }),
    service: async () => {
      const svc = await api('/r/services', { query: { size: 100, status: 'active' } }).catch(() => ({ items: [] }));
      modal({ title: 'Add service / charge', body: `<form class="form-grid" style="grid-template-columns:1fr 1fr">
        <div class="field full"><label>Service</label><select class="input" name="service_id"><option value="">Custom charge…</option>${svc.items.map((s) => `<option value="${s.id}" data-p="${s.price}">${esc(s.name)} — ${money(s.price)}</option>`).join('')}</select></div>
        <div class="field"><label>Title (for custom)</label><input class="input" name="title"></div><div class="field"><label>Price</label><input class="input" type="number" name="price"></div>
        <div class="field"><label>Qty</label><input class="input" type="number" name="qty" value="1"></div><div class="field"><label>Tax %</label><input class="input" type="number" name="tax_pct" value="0"></div></form>`,
      onOpen: (ov) => { const s = ov.querySelector('[name=service_id]'); s.onchange = () => { ov.querySelector('[name=price]').value = s.selectedOptions[0].dataset.p || ''; }; },
      actions: [{ label: 'Cancel' }, { label: 'Add to bill', cls: 'primary', onClick: async (close, ov) => { await api(`/bookings/${id}/items`, { method: 'POST', body: readForm(ov.querySelector('form')) }); close(); changed(); } }] });
    },
    room: async (b) => {
      const av = await api('/availability', { query: { frm: b.check_in, to: b.check_out } });
      const mine = b.items.filter((i) => i.kind === 'room');
      modal({ title: 'Room change', body: `<form class="form-grid" style="grid-template-columns:1fr 1fr">
        <div class="field"><label>From room</label><select class="input" name="old_room_id">${mine.map((i) => `<option value="${i.room_id}">${esc(i.room_number)}</option>`).join('')}</select></div>
        <div class="field"><label>To room</label><select class="input" name="new_room_id">${av.rooms.filter((r) => r.available).map((r) => `<option value="${r.id}" data-r="${r.rate}">${esc(r.number)} · ${esc(r.type_name || '')} · ${money(r.rate)}</option>`).join('')}</select></div>
        <div class="field full"><label>New rate (leave empty to keep the current rate)</label><input class="input" type="number" name="rate"></div></form>`,
      actions: [{ label: 'Cancel' }, { label: 'Change room', cls: 'primary', onClick: async (close, ov) => { await api(`/bookings/${id}/room-change`, { method: 'POST', body: readForm(ov.querySelector('form')) }); close(); toast('Room changed', 'good'); changed(); } }] });
    },
    extend: (b) => modal({ title: 'Change check-out date', body: `<div class="field"><label>New check-out</label><input class="input" type="date" name="check_out" value="${b.check_out}"></div>`,
      actions: [{ label: 'Cancel' }, { label: 'Save', cls: 'primary', onClick: async (close, ov) => { await api(`/bookings/${id}/extend`, { method: 'POST', body: { check_out: ov.querySelector('[name=check_out]').value } }); close(); changed(); } }] }),
    print: () => window.open(`#/print/booking/${id}`, '_blank'),
  };
  await render();
  return { refresh: render };
}

export async function folioPage(el, { id }) {
  el.innerHTML = '<div style="max-width:980px"><a href="#/bookings/history" class="small">← Booking history</a><div data-f style="margin-top:12px"></div></div>';
  const f = await folio(el.querySelector('[data-f]'), +id);
  return { refresh: f.refresh, modules: ['bookings', 'frontdesk'] };
}

// printable invoice
export async function printBill(el, { id }) {
  const b = await api(`/bookings/${id}`);
  const t = b.totals;
  document.body.classList.add('print-mode');
  el.innerHTML = `<div class="card" style="max-width:820px;margin:auto"><div class="card-b">
    <div class="row" style="justify-content:space-between;align-items:flex-start"><div><h2>${esc(S.settings.hotel_name)}</h2><div class="muted small">${esc(S.settings.address)}<br>${esc(S.settings.phone)} ${esc(S.settings.email)}</div></div>
      <div style="text-align:right"><h3>INVOICE</h3><div class="small">#${esc(b.order_no)}<br>${fdate(today())}</div></div></div>
    <hr style="border:0;border-top:1px solid var(--border);margin:16px 0">
    <dl class="kv"><dt>Guest</dt><dd>${esc(b.customer.name)}</dd><dt>Contact</dt><dd>${esc(b.customer.phone || '')}</dd><dt>Room(s)</dt><dd>${esc(b.rooms || '')}</dd>
      <dt>Stay</dt><dd>${fdate(b.check_in)} → ${fdate(b.check_out)}</dd></dl>
    <div style="margin:16px 0">${table([{ label: 'Description', key: 'title' }, { label: 'Qty', num: true, render: (i) => num(i.qty) }, { label: 'Rate', num: true, render: (i) => money(i.price, false) },
      { label: 'Disc %', num: true, key: 'discount_pct' }, { label: 'Tax %', num: true, key: 'tax_pct' }, { label: 'Amount', num: true, render: (i) => money(i.total, false) }], b.items)}</div>
    <div class="folio-sum" style="max-width:320px;margin-left:auto"><div><span>Total bill</span><b>${money(t.total)}</b></div><div><span>Paid</span><span>${money(t.paid)}</span></div><div class="big"><span>Balance due</span><span>${money(Math.max(0, t.due))}</span></div></div>
    <p class="small muted" style="margin-top:40px">Thank you for staying with us. · Printed by ${esc(S.me.full_name)}</p>
    <div class="row no-print" style="margin-top:20px"><button class="btn primary" data-p>${icon('print')} Print</button></div></div></div>`;
  el.querySelector('[data-p]').onclick = () => window.print();
  setTimeout(() => window.print(), 400);
}
