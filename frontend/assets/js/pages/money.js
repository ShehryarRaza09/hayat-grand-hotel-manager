// Accounts, Banking and Reports.
import { S, api, esc, money, num, fdate, fdt, badge, icon, modal, toast, fail, confirmBox, can, isAdmin, today, monthStart } from '../core.js';
import { table, pager, dateFilter, wireDates, printHead, debounce, refOptions, readForm, lineChart, barChart, barList } from '../ui.js';

// =================================================================== ACCOUNTS
export async function voucherForm(el, params, { direction }) {
  const [accts, banks] = await Promise.all([api('/r/chart_accounts', { query: { size: 500 } }), can('banking') ? refOptions('bank_accounts', true) : api('/r/bank_accounts/options').catch(() => [])]);
  const pref = direction === 'receive' ? ['income', 'asset', 'liability', 'equity'] : ['expense', 'liability', 'asset', 'equity'];
  const sorted = accts.items.sort((a, b) => pref.indexOf(a.type) - pref.indexOf(b.type) || a.code.localeCompare(b.code));
  const recv = direction === 'receive';
  el.innerHTML = `<div class="grid g-2-1" style="align-items:start"><div class="card"><div class="card-h"><div><h3>${recv ? 'Cash / Cheque Receive' : 'Cash / Cheque Pay'}</h3>
    <div class="sub">${recv ? 'Record money coming in (other than room and restaurant payments, which are recorded automatically).' : 'Record an expense or any money going out.'}</div></div></div>
    <form class="card-b stack"><div class="form-grid">
      <div class="field"><label>Date *</label><input class="input" type="date" name="date" value="${today()}" required></div>
      <div class="field"><label>Account *</label><select class="input" name="account_id" required><option value="">— Choose —</option>${sorted.map((a) => `<option value="${a.id}">${esc(a.code)} · ${esc(a.name)} (${a.type})</option>`).join('')}</select></div>
      <div class="field"><label>Amount *</label><input class="input" type="number" name="amount" min="1" required></div>
      <div class="field"><label>Method</label><select class="input" name="method"><option value="cash">Cash</option><option value="cheque">Cheque</option><option value="bank">Bank transfer</option><option value="card">Card</option></select></div>
      <div class="field" data-bank hidden><label>Bank account</label><select class="input" name="bank_account_id"><option value="">— Choose —</option>${banks.map((b) => `<option value="${b.id}">${esc(b.label)}</option>`).join('')}</select></div>
      <div class="field" data-chq hidden><label>Cheque no.</label><input class="input" name="cheque_no"></div>
      <div class="field"><label>${recv ? 'Received from' : 'Paid to'}</label><input class="input" name="party"></div>
      <div class="field full"><label>Description</label><textarea class="input" name="description"></textarea></div></div>
      <div class="row"><button class="btn primary" type="submit">${icon('check')} Save voucher</button></div></form></div>
    <div class="card"><div class="card-h"><h3>Recent ${recv ? 'receipts' : 'payments'}</h3></div><div data-recent></div></div></div>`;
  const form = el.querySelector('form');
  const m = form.method;
  m.onchange = () => { el.querySelector('[data-bank]').hidden = !['bank', 'cheque'].includes(m.value); el.querySelector('[data-chq]').hidden = m.value !== 'cheque'; };
  const recent = async () => {
    const d = await api('/transactions', { query: { direction, size: 8, frm: '2000-01-01', to: today() } });
    el.querySelector('[data-recent]').innerHTML = `<div class="card-b list-rows">${d.items.map((t) => `<div><div><b>${esc(t.account)}</b><div class="small muted">${fdate(t.date)} · ${esc(t.party || '')} · ${esc(t.voucher_no)}</div></div><b class="num" style="margin-left:auto">${money(t.amount)}</b></div>`).join('') || '<div class="muted">None yet</div>'}</div>`;
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    try { const r = await api('/transactions', { method: 'POST', body: { ...readForm(form), direction } }); toast(`Voucher ${r.voucher_no} saved`, 'good'); form.reset(); form.date.value = today(); m.onchange(); recent(); } catch (err) { fail(err); }
  };
  await recent();
  return { refresh: recent, modules: ['accounts'] };
}

export async function transactions(el) {
  const st = { frm: monthStart(), to: today(), direction: '', method: '', q: '', page: 1, size: 30 };
  el.innerHTML = `${printHead('Transaction History')}<div class="card"><div class="card-h"><div><h3>Transaction history</h3><div class="sub" data-sub></div></div>
    <div class="right"><div class="search">${icon('search')}<input class="input" placeholder="Voucher, party, description" data-q></div><button class="btn" data-print>${icon('print')} Print</button></div></div>
    <div class="card-b">${dateFilter(st.frm, st.to, `<div class="field"><label>Type</label><select class="input" data-d><option value="">All</option><option value="receive">Received</option><option value="pay">Paid</option></select></div>
      <div class="field"><label>Method</label><select class="input" data-m><option value="">All</option><option>cash</option><option>bank</option><option>cheque</option><option>card</option></select></div>`)}</div><div data-body></div></div>`;
  const load = async () => {
    const d = await api('/transactions', { query: st });
    el.querySelector('[data-sub]').textContent = `Received ${money(d.sums.received)} · Paid ${money(d.sums.paid)} · Net ${money(d.sums.received - d.sums.paid)}`;
    el.querySelector('[data-body]').innerHTML = table([{ label: 'Date', render: (t) => fdate(t.date) }, { label: 'Voucher', key: 'voucher_no' }, { label: 'Type', render: (t) => badge(t.direction) },
      { label: 'Account', render: (t) => `${esc(t.account || '')}<div class="small muted">${esc(t.account_code || '')}</div>` }, { label: 'Party', key: 'party' }, { label: 'Description', key: 'description' },
      { label: 'Method', render: (t) => esc(t.method) + (t.bank_name ? `<div class="small muted">${esc(t.bank_name)}${t.cheque_no ? ' · #' + esc(t.cheque_no) : ''}</div>` : '') },
      { label: 'In', num: true, render: (t) => t.direction === 'receive' ? `<span style="color:var(--good)">${money(t.amount, false)}</span>` : '' },
      { label: 'Out', num: true, render: (t) => t.direction === 'pay' ? `<span style="color:var(--bad)">${money(t.amount, false)}</span>` : '' },
      { label: 'By', render: (t) => `<span class="small">${esc(t.created_by_name || '')}</span>` },
      { label: '', cls: 'actions', render: (t) => can('accounts', true) && (isAdmin() || ['manual', 'transfer'].includes(t.ref_type)) ? `<button class="btn sm ghost danger" data-del="${t.id}">${icon('trash')}</button>` : '' }],
    d.items, { empty: 'No transactions in this period' }) + pager(d.total, st.page, st.size);
  };
  wireDates(el, (r) => { Object.assign(st, r, { page: 1 }); load(); });
  el.querySelector('[data-d]').onchange = (e) => { st.direction = e.target.value; st.page = 1; load(); };
  el.querySelector('[data-m]').onchange = (e) => { st.method = e.target.value; st.page = 1; load(); };
  el.querySelector('[data-q]').oninput = debounce((e) => { st.q = e.target.value; st.page = 1; load(); }, 250);
  el.querySelector('[data-print]').onclick = () => window.print();
  el.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-page],[data-del]'); if (!t) return;
    if (t.dataset.page) { st.page = +t.dataset.page; load(); }
    if (t.dataset.del && await confirmBox('Delete this voucher? Balances will change.', { ok: 'Delete', danger: true })) { await api(`/transactions/${t.dataset.del}`, { method: 'DELETE' }).catch(fail); load(); }
  });
  await load();
  return { refresh: load, modules: ['accounts'] };
}

const ledgerCols = [{ label: 'Date', render: (e) => fdate(e.date) }, { label: 'Voucher', key: 'voucher_no' }, { label: 'Account', key: 'account' }, { label: 'Particulars', render: (e) => esc([e.party, e.description].filter(Boolean).join(' — ')) },
  { label: 'Receipt', num: true, render: (e) => e.direction === 'receive' ? money(e.amount, false) : '' }, { label: 'Payment', num: true, render: (e) => e.direction === 'pay' ? money(e.amount, false) : '' },
  { label: 'Balance', num: true, render: (e) => `<b>${money(e.balance, false)}</b>` }];

export async function cashbook(el) {
  const st = { frm: monthStart(), to: today() };
  el.innerHTML = `${printHead('Cash Book')}<div class="card"><div class="card-h"><div><h3>Cash book</h3><div class="sub">Cash receipts and payments with running balance</div></div><div class="right"><button class="btn" data-print>${icon('print')} Print</button></div></div>
    <div class="card-b">${dateFilter(st.frm, st.to)}</div><div data-body></div></div>`;
  const load = async () => {
    const d = await api('/cashbook', { query: st });
    el.querySelector('[data-body]').innerHTML = `<div class="card-b grid g4" style="padding-top:0">${[['Opening balance', d.opening], ['Cash received', d.received], ['Cash paid', d.paid], ['Closing balance', d.closing]].map(([l, v]) => `<div style="padding:12px 14px;background:var(--surface-2);border-radius:10px"><div class="small muted">${l}</div><b style="font-size:18px">${money(v)}</b></div>`).join('')}</div>` +
      table(ledgerCols, d.entries, { empty: 'No cash entries in this period', foot: ['', '', '', 'Totals', { num: true, html: money(d.received, false) }, { num: true, html: money(d.paid, false) }, { num: true, html: money(d.closing, false) }] });
  };
  wireDates(el, (r) => { Object.assign(st, r); load(); });
  el.querySelector('[data-print]').onclick = () => window.print();
  await load();
  return { refresh: load, modules: ['accounts'] };
}

export async function receiptsPayments(el) {
  const st = { frm: monthStart(), to: today() };
  el.innerHTML = `${printHead('Receipts and Payments')}<div class="card"><div class="card-h"><div><h3>Receipts and payments</h3><div class="sub">Grouped by account</div></div><div class="right"><button class="btn" data-print>${icon('print')} Print</button></div></div>
    <div class="card-b">${dateFilter(st.frm, st.to)}</div><div data-body class="card-b grid g2" style="padding-top:0"></div></div>`;
  const load = async () => {
    const d = await api('/receipts-payments', { query: st });
    const cols = [{ label: 'Code', key: 'code' }, { label: 'Account', key: 'name' }, { label: 'Entries', num: true, key: 'n' }, { label: 'Amount', num: true, render: (r) => money(r.amount, false) }];
    el.querySelector('[data-body]').innerHTML = `<div><h4 style="margin-bottom:8px;color:var(--good)">Receipts</h4>${table(cols, d.receipts, { foot: ['', 'Total receipts', '', { num: true, html: money(d.total_receipts, false) }] })}</div>
      <div><h4 style="margin-bottom:8px;color:var(--bad)">Payments</h4>${table(cols, d.payments, { foot: ['', 'Total payments', '', { num: true, html: money(d.total_payments, false) }] })}</div>
      <div class="full" style="grid-column:1/-1"><div class="due-pill ${d.total_receipts >= d.total_payments ? 'ok' : ''}"><span>Surplus / (deficit)</span><span>${money(d.total_receipts - d.total_payments)}</span></div></div>`;
  };
  wireDates(el, (r) => { Object.assign(st, r); load(); });
  el.querySelector('[data-print]').onclick = () => window.print();
  await load();
  return { refresh: load, modules: ['accounts'] };
}

// =================================================================== BANKING
export async function banking(el) {
  const st = { bank: null, frm: monthStart(), to: today() };
  const load = async () => {
    const s = await api('/banking/summary');
    st.bank = st.bank || s.accounts[0]?.id;
    el.innerHTML = `<div class="stack"><div class="grid g4">
      <div class="card kpi tone-teal"><div class="ico">${icon('cash')}</div><div><div class="lbl">Cash in hand</div><div class="val">${money(s.cash_in_hand)}</div></div></div>
      <div class="card kpi tone-indigo"><div class="ico">${icon('bank')}</div><div><div class="lbl">Total in banks</div><div class="val">${money(s.total_bank)}</div></div></div>
      ${s.accounts.slice(0, 2).map((b) => `<div class="card kpi tone-sky"><div class="ico">${icon('wallet')}</div><div><div class="lbl">${esc(b.bank_name)} · ${esc(b.account_no || '')}</div><div class="val">${money(b.balance)}</div></div></div>`).join('')}</div>
      <div class="card"><div class="card-h"><div><h3>Bank ledger</h3><div class="sub">Deposits, withdrawals, cheques and transfers</div></div>
        <div class="right"><select class="input" data-bank style="min-width:220px">${s.accounts.map((b) => `<option value="${b.id}" ${b.id === st.bank ? 'selected' : ''}>${esc(b.bank_name)} — ${esc(b.account_title || '')}</option>`).join('')}</select>
        ${can('banking', true) ? `<a class="btn primary" href="#/banking/transfer">${icon('plus')} Deposit / Withdraw</a>` : ''}</div></div>
        <div class="card-b">${dateFilter(st.frm, st.to)}</div><div data-ledger></div></div></div>`;
    el.querySelector('[data-bank]').onchange = (e) => { st.bank = +e.target.value; ledger(); };
    wireDates(el, (r) => { Object.assign(st, r); ledger(); });
    await ledger();
  };
  const ledger = async () => {
    const box = el.querySelector('[data-ledger]');
    if (!st.bank) { box.innerHTML = `<div class="empty">No bank accounts yet — add one under Banking → Bank Accounts.</div>`; return; }
    const d = await api('/banking/ledger', { query: { bank_account_id: st.bank, frm: st.frm, to: st.to } });
    box.innerHTML = `<div class="card-b row" style="padding-top:0"><span class="muted">Opening</span><b>${money(d.opening)}</b><span class="spacer"></span><span class="muted">Closing</span><b>${money(d.closing)}</b></div>` + table(ledgerCols, d.entries, { empty: 'No bank entries in this period' });
  };
  await load();
  return { refresh: load, modules: ['banking'] };
}

export async function bankTransfer(el) {
  const banks = await refOptions('bank_accounts', true);
  el.innerHTML = `<div class="card" style="max-width:640px"><div class="card-h"><div><h3>Deposit / Withdraw</h3><div class="sub">Move money between cash in hand and a bank account</div></div></div>
    <form class="card-b stack"><div class="tabs" data-t><button type="button" class="on" data-v="deposit">${icon('arrowin')} Deposit cash to bank</button><button type="button" data-v="withdraw">${icon('arrowout')} Withdraw from bank</button></div>
    <div class="form-grid"><div class="field"><label>Bank account *</label><select class="input" name="bank_account_id" required>${banks.map((b) => `<option value="${b.id}">${esc(b.label)}</option>`).join('')}</select></div>
    <div class="field"><label>Amount *</label><input class="input" type="number" name="amount" required min="1"></div><div class="field"><label>Date</label><input class="input" type="date" name="date" value="${today()}"></div>
    <div class="field"><label>Reference / slip no.</label><input class="input" name="reference"></div></div><div><button class="btn primary">${icon('check')} Save</button></div></form></div>`;
  let type = 'deposit';
  el.querySelectorAll('[data-v]').forEach((b) => b.onclick = () => { type = b.dataset.v; el.querySelectorAll('[data-v]').forEach((x) => x.classList.toggle('on', x === b)); });
  el.querySelector('form').onsubmit = async (e) => { e.preventDefault(); try { await api('/banking/transfer', { method: 'POST', body: { ...readForm(e.target), type } }); toast('Saved', 'good'); location.hash = '#/banking'; } catch (err) { fail(err); } };
  return { modules: [] };
}

// =================================================================== REPORTS
function reportShell(el, title, sub, frm, to) {
  el.innerHTML = `${printHead(title, `${fdate(frm)} – ${fdate(to)}`)}<div class="stack"><div class="card"><div class="card-h"><div><h3>${title}</h3><div class="sub">${sub}</div></div><div class="right"><button class="btn" data-print>${icon('print')} Print</button></div></div>
    <div class="card-b">${dateFilter(frm, to)}</div></div><div data-body class="stack"><div class="spin"></div></div></div>`;
  el.querySelector('[data-print]').onclick = () => window.print();
  return el.querySelector('[data-body]');
}
const stat = (l, v, tone = '') => `<div class="card kpi"><div><div class="lbl">${l}</div><div class="val" style="${tone ? `color:var(--${tone})` : ''}">${v}</div></div></div>`;
const md = (s) => s.slice(8, 10) + '/' + s.slice(5, 7);

export async function salesReport(el) {
  const st = { frm: monthStart(), to: today() };
  const body = reportShell(el, 'Sales Report', 'Restaurant sales and room payments', st.frm, st.to);
  const load = async () => {
    const d = await api('/reports/sales', { query: st });
    const roomTotal = d.room_payments.reduce((a, r) => a + r.total, 0);
    body.innerHTML = `<div class="grid g4">${stat('Restaurant sales', money(d.total))}${stat('Orders', num(d.orders))}${stat('Average order', money(d.orders ? d.total / d.orders : 0))}${stat('Room payments received', money(roomTotal))}</div>
      <div class="card"><div class="card-h"><h3>Restaurant sales per day</h3></div><div class="card-b"><div data-c></div></div></div>
      <div class="grid g2"><div class="card"><div class="card-h"><h3>Best-selling items</h3></div><div class="card-b">${barList(d.top.map((t) => ({ label: t.name, value: t.total })), (v) => money(v), 'var(--series-2)')}</div></div>
      <div class="card"><div class="card-h"><h3>Daily summary</h3></div>${table([{ label: 'Day', render: (r) => fdate(r.day) }, { label: 'Orders', num: true, key: 'orders' }, { label: 'Discount', num: true, render: (r) => money(r.discount, false) }, { label: 'Total', num: true, render: (r) => money(r.total, false) }], d.daily, { foot: ['Total', { num: true, html: num(d.orders) }, '', { num: true, html: money(d.total, false) }] })}</div></div>`;
    if (d.daily.length) barChart(body.querySelector('[data-c]'), { labels: d.daily.map((r) => md(r.day)), fmt: (v) => money(v), series: [{ name: 'Sales', color: 'var(--series-2)', values: d.daily.map((r) => r.total) }] });
    else body.querySelector('[data-c]').innerHTML = '<div class="empty">No sales in this period</div>';
  };
  wireDates(el, (r) => { Object.assign(st, r); load(); });
  await load();
  return { refresh: load, modules: ['restaurant', 'reports'] };
}

export async function purchaseReport(el) {
  const st = { frm: monthStart(), to: today() };
  const body = reportShell(el, 'Purchase Report', 'Received purchases by supplier and item', st.frm, st.to);
  const load = async () => {
    const d = await api('/reports/purchases', { query: st });
    body.innerHTML = `<div class="grid g3">${stat('Total purchased', money(d.total))}${stat('Suppliers', num(d.by_supplier.length))}${stat('Pending orders value', money(d.pending_total), 'warn')}</div>
      <div class="grid g2"><div class="card"><div class="card-h"><h3>By supplier</h3></div>${table([{ label: 'Supplier', key: 'supplier' }, { label: 'Orders', num: true, key: 'orders' }, { label: 'Total', num: true, render: (r) => money(r.total, false) }], d.by_supplier)}</div>
      <div class="card"><div class="card-h"><h3>By item</h3></div><div class="card-b">${barList(d.by_item.map((i) => ({ label: i.name, value: i.total })), (v) => money(v))}</div></div></div>`;
  };
  wireDates(el, (r) => { Object.assign(st, r); load(); });
  await load();
  return { refresh: load, modules: ['purchase', 'reports'] };
}

export async function expensesReport(el) {
  const st = { frm: monthStart(), to: today() };
  const body = reportShell(el, 'Expenses Report', 'Payments posted to expense accounts', st.frm, st.to);
  const load = async () => {
    const d = await api('/reports/expenses', { query: st });
    body.innerHTML = `<div class="grid g-2-1"><div class="card"><div class="card-h"><h3>Expense entries</h3><span class="sub">${d.entries.length} entries</span></div>
      ${table([{ label: 'Date', render: (r) => fdate(r.date) }, { label: 'Voucher', key: 'voucher_no' }, { label: 'Account', key: 'account' }, { label: 'Paid to', key: 'party' }, { label: 'Method', key: 'method' }, { label: 'Amount', num: true, render: (r) => money(r.amount, false) }], d.entries, { foot: ['', '', '', '', 'Total', { num: true, html: money(d.total, false) }] })}</div>
      <div class="card"><div class="card-h"><h3>By account</h3></div><div class="card-b">${barList(d.by_account.map((a) => ({ label: a.name, value: a.total })), (v) => money(v))}</div></div></div>`;
  };
  wireDates(el, (r) => { Object.assign(st, r); load(); });
  await load();
  return { refresh: load, modules: ['accounts', 'reports'] };
}

export async function cashflow(el) {
  const st = { frm: today().slice(0, 4) + '-01-01', to: today() };
  const body = reportShell(el, 'Cashflow Statement', 'Money in and out by month (cash ↔ bank transfers excluded)', st.frm, st.to);
  const load = async () => {
    const d = await api('/reports/cashflow', { query: st });
    body.innerHTML = `<div class="grid g4">${stat('Opening balance', money(d.opening))}${stat('Inflow', money(d.inflow), 'good')}${stat('Outflow', money(d.outflow), 'bad')}${stat('Closing balance', money(d.closing))}</div>
      <div class="card"><div class="card-h"><h3>Inflow vs outflow</h3><div class="right legend"><span><i style="background:var(--series-1)"></i>Inflow</span><span><i style="background:var(--series-2)"></i>Outflow</span></div></div><div class="card-b"><div data-c></div></div></div>
      <div class="grid g2"><div class="card"><div class="card-h"><h3>Monthly</h3></div>${table([{ label: 'Month', key: 'month' }, { label: 'Inflow', num: true, render: (r) => money(r.inflow, false) }, { label: 'Outflow', num: true, render: (r) => money(r.outflow, false) }, { label: 'Net', num: true, render: (r) => `<b style="color:var(--${r.inflow >= r.outflow ? 'good' : 'bad'})">${money(r.inflow - r.outflow, false)}</b>` }], d.monthly)}</div>
      <div class="card"><div class="card-h"><h3>By account</h3></div>${table([{ label: 'Account', key: 'name' }, { label: 'Flow', render: (r) => badge(r.direction) }, { label: 'Amount', num: true, render: (r) => money(r.total, false) }], d.by_account)}</div></div>`;
    if (d.monthly.length) lineChart(body.querySelector('[data-c]'), { labels: d.monthly.map((m) => m.month), area: false, fmt: (v) => money(v), series: [
      { name: 'Inflow', color: 'var(--series-1)', values: d.monthly.map((m) => m.inflow) }, { name: 'Outflow', color: 'var(--series-2)', values: d.monthly.map((m) => m.outflow) }] });
  };
  wireDates(el, (r) => { Object.assign(st, r); load(); });
  await load();
  return { refresh: load, modules: ['accounts', 'reports'] };
}

export async function pnl(el) {
  const st = { frm: monthStart(), to: today() };
  const body = reportShell(el, 'Profit & Loss Account', 'Income and expenses posted in the period', st.frm, st.to);
  const load = async () => {
    const d = await api('/reports/pnl', { query: st });
    const cols = [{ label: 'Code', key: 'code' }, { label: 'Account', key: 'name' }, { label: 'Amount', num: true, render: (r) => money(r.net, false) }];
    body.innerHTML = `<div class="grid g3">${stat('Total income', money(d.total_income), 'good')}${stat('Total expenses', money(d.total_expense), 'bad')}${stat(d.net >= 0 ? 'Net profit' : 'Net loss', money(Math.abs(d.net)), d.net >= 0 ? 'good' : 'bad')}</div>
      <div class="grid g2"><div class="card"><div class="card-h"><h3>Income</h3></div>${table(cols, d.income, { foot: ['', 'Total income', { num: true, html: money(d.total_income, false) }] })}</div>
      <div class="card"><div class="card-h"><h3>Expenses</h3></div>${table(cols, d.expense, { foot: ['', 'Total expenses', { num: true, html: money(d.total_expense, false) }] })}</div></div>
      <div class="alert info">${icon('alert')} Rooms billed in this period (including amounts not yet collected): <b>${money(d.billed_rooms)}</b>. Figures above are on a cash basis.</div>`;
  };
  wireDates(el, (r) => { Object.assign(st, r); load(); });
  await load();
  return { refresh: load, modules: ['accounts', 'reports'] };
}
