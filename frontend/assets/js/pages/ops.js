// Restaurant (POS, Sales History, Inventory) and Purchase (new order, direct purchase, history, pending).
import { S, api, esc, money, num, fdate, fdt, badge, icon, modal, toast, fail, confirmBox, can, today, monthStart } from '../core.js';
import { table, pager, dateFilter, wireDates, printHead, debounce, refOptions, readForm } from '../ui.js';

// =================================================================== POS
export async function pos(el) {
  const [menu, cats, running] = await Promise.all([api('/r/menu_items', { query: { size: 500, status: 'active' } }), refOptions('menu_categories', true),
    api('/frontdesk').then((d) => d.running.filter((b) => b.status === 'checked_in')).catch(() => [])]);
  const st = { cat: '', q: '', cart: new Map() };
  el.innerHTML = `<div class="pos">
    <div class="card"><div class="card-h"><h3>Point of Sale</h3><div class="right"><div class="search">${icon('search')}<input class="input" placeholder="Search or scan barcode" data-q></div></div></div>
      <div class="card-b stack"><div class="chips" data-cats></div><div class="menu-grid" data-menu></div></div></div>
    <div class="card" style="position:sticky;top:80px"><div class="card-h"><h3>Current order</h3><div class="right"><button class="btn sm ghost" data-clear>Clear</button></div></div>
      <div class="card-b"><div data-cart></div>
      <div class="form-grid" style="grid-template-columns:1fr 1fr;margin-top:14px">
        <div class="field"><label>Table / Ref</label><input class="input" data-table></div>
        <div class="field"><label>Customer</label><input class="input" data-cust placeholder="Walk-in"></div>
        <div class="field"><label>Discount (${esc(S.settings.currency)})</label><input class="input" type="number" data-disc value="0" min="0"></div>
        <div class="field"><label>Tax %</label><input class="input" type="number" data-tax value="0" min="0"></div>
        <div class="field full"><label>Payment</label><div class="tabs" data-pm><button class="on" data-m="cash">Cash</button><button data-m="card">Card</button>${running.length ? '<button data-m="room">Charge to room</button>' : ''}</div></div>
        <div class="field full hidden" data-roomsel><label>Guest room</label><select class="input" data-booking>${running.map((b) => `<option value="${b.id}">Room ${esc(b.rooms)} · ${esc(b.customer_name)}</option>`).join('')}</select></div>
      </div>
      <div class="folio-sum" data-tot style="margin-top:14px"></div>
      <button class="btn primary block" data-pay style="margin-top:14px">${icon('check')} Complete sale</button></div></div></div>`;
  const $ = (s) => el.querySelector(s);
  let method = 'cash';
  const drawMenu = () => {
    $('[data-cats]').innerHTML = `<button class="chip ${!st.cat ? 'on' : ''}" data-c="">All</button>` + cats.map((c) => `<button class="chip ${String(st.cat) === String(c.id) ? 'on' : ''}" data-c="${c.id}">${esc(c.label)}</button>`).join('');
    const items = menu.items.filter((m) => (!st.cat || String(m.category_id) === String(st.cat)) && (!st.q || (m.name + ' ' + (m.barcode || '')).toLowerCase().includes(st.q.toLowerCase())));
    $('[data-menu]').innerHTML = items.map((m) => `<div class="mi" data-add="${m.id}"><b>${esc(m.name)}</b><span class="s">${esc(m.category_id__label || '')}${m.stock != null ? ' · stock ' + num(m.stock) : ''}</span><span class="p">${money(m.price)}</span></div>`).join('') || '<div class="empty">No items</div>';
  };
  const totals = () => {
    const sub = [...st.cart.values()].reduce((a, l) => a + l.qty * l.m.price, 0);
    const disc = +$('[data-disc]').value || 0, tax = (sub - disc) * (+$('[data-tax]').value || 0) / 100;
    return { sub, disc, tax, total: sub - disc + tax };
  };
  const drawCart = () => {
    $('[data-cart]').innerHTML = st.cart.size ? [...st.cart.values()].map((l) => `<div class="cart-line"><div><b>${esc(l.m.name)}</b><div class="small muted">${money(l.m.price)}</div></div>
      <span class="qty"><button data-dec="${l.m.id}">−</button><span>${l.qty}</span><button data-inc="${l.m.id}">+</button></span><b class="num" style="min-width:70px">${money(l.qty * l.m.price, false)}</b></div>`).join('')
      : `<div class="empty">${icon('utensils')}<div>Tap menu items to add them</div></div>`;
    const t = totals();
    $('[data-tot]').innerHTML = `<div><span>Subtotal</span><span>${money(t.sub)}</span></div>${t.disc ? `<div><span>Discount</span><span>− ${money(t.disc)}</span></div>` : ''}${t.tax ? `<div><span>Tax</span><span>${money(t.tax)}</span></div>` : ''}<div class="big"><span>Total</span><span>${money(t.total)}</span></div>`;
  };
  el.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-add],[data-inc],[data-dec],[data-c],[data-m],[data-clear],[data-pay]');
    if (!t) return;
    if (t.dataset.c !== undefined) { st.cat = t.dataset.c; drawMenu(); }
    const id = +(t.dataset.add || t.dataset.inc || t.dataset.dec);
    if (t.dataset.add || t.dataset.inc) { const m = menu.items.find((x) => x.id === id); const l = st.cart.get(id) || { m, qty: 0 }; l.qty++; st.cart.set(id, l); drawCart(); }
    if (t.dataset.dec) { const l = st.cart.get(id); l.qty--; if (l.qty <= 0) st.cart.delete(id); drawCart(); }
    if (t.dataset.m) { method = t.dataset.m; $('[data-pm]').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === t)); $('[data-roomsel]').classList.toggle('hidden', method !== 'room'); }
    if (t.dataset.clear !== undefined) { st.cart.clear(); drawCart(); }
    if (t.dataset.pay !== undefined) {
      if (!st.cart.size) return toast('Add items first', 'bad');
      if (!can('restaurant', true)) return toast('Your role cannot record sales', 'bad');
      t.disabled = true;
      try {
        const r = await api('/pos/sales', { method: 'POST', body: { items: [...st.cart.values()].map((l) => ({ menu_item_id: l.m.id, qty: l.qty })),
          discount: $('[data-disc]').value, tax_pct: $('[data-tax]').value, payment_method: method, booking_id: method === 'room' ? $('[data-booking]').value : null,
          customer_name: $('[data-cust]').value, table_no: $('[data-table]').value } });
        toast(`Sale ${r.sale_no} completed · ${money(r.total)}`, 'good');
        st.cart.clear(); drawCart(); receipt(r.id);
      } catch (err) { fail(err); } finally { t.disabled = false; }
    }
  });
  $('[data-q]').oninput = (e) => { st.q = e.target.value; drawMenu(); };
  $('[data-q]').onkeydown = (e) => { if (e.key === 'Enter') { const m = menu.items.find((x) => x.barcode && x.barcode.toLowerCase() === e.target.value.toLowerCase()); if (m) { el.querySelector(`[data-add="${m.id}"]`)?.click(); e.target.value = ''; st.q = ''; drawMenu(); } } };
  el.addEventListener('input', (e) => { if (e.target.matches('[data-disc],[data-tax]')) drawCart(); });
  drawMenu(); drawCart();
  return { modules: [] };
}

async function receipt(id) {
  const s = await api(`/pos/sales/${id}`);
  modal({ title: `Receipt ${s.sale_no}`, body: `<div style="font-family:Consolas,monospace;font-size:12.5px;max-width:320px;margin:auto">
    <div style="text-align:center"><b>${esc(S.settings.hotel_name)}</b><br>${fdt(s.created_at)}<br>${s.table_no ? 'Table ' + esc(s.table_no) : ''}</div><hr>
    ${s.items.map((i) => `<div class="row" style="justify-content:space-between"><span>${num(i.qty)} × ${esc(i.name)}</span><span>${num(i.total)}</span></div>`).join('')}<hr>
    <div class="row" style="justify-content:space-between"><span>Discount</span><span>${num(s.discount)}</span></div><div class="row" style="justify-content:space-between"><span>Tax</span><span>${num(s.tax)}</span></div>
    <div class="row" style="justify-content:space-between;font-size:15px"><b>TOTAL</b><b>${money(s.total)}</b></div><div style="text-align:center;margin-top:8px">${esc(s.payment_method)} · ${esc(s.cashier || '')}</div></div>`,
  actions: [{ label: 'Close' }, { label: 'Print', cls: 'primary', onClick: () => window.print() }] });
}

export async function salesHistory(el) {
  const st = { frm: monthStart(), to: today(), q: '', page: 1, size: 25 };
  el.innerHTML = `${printHead('Restaurant Sales History')}<div class="card"><div class="card-h"><div><h3>Sales history</h3><div class="sub" data-sub></div></div>
    <div class="right"><div class="search">${icon('search')}<input class="input" placeholder="Sale no. or customer" data-q></div><button class="btn" data-print>${icon('print')} Print</button></div></div>
    <div class="card-b">${dateFilter(st.frm, st.to)}</div><div data-body></div></div>`;
  const load = async () => {
    const d = await api('/pos/sales', { query: st });
    el.querySelector('[data-sub]').textContent = `${num(d.sums.n)} sales · ${money(d.sums.total)}`;
    el.querySelector('[data-body]').innerHTML = table([{ label: 'Sale no.', render: (r) => `<button type="button" class="link" data-r="${r.id}">${esc(r.sale_no)}</button>` }, { label: 'Date', render: (r) => fdt(r.created_at) },
      { label: 'Customer', render: (r) => esc(r.customer_name || 'Walk-in') + (r.order_no ? `<div class="small muted">Room bill ${esc(r.order_no)}</div>` : '') }, { label: 'Table', key: 'table_no' },
      { label: 'Payment', render: (r) => badge(r.status === 'charged_to_room' ? 'charged_to_room' : r.payment_method) }, { label: 'Cashier', key: 'cashier' },
      { label: 'Discount', num: true, render: (r) => money(r.discount, false) }, { label: 'Total', num: true, render: (r) => `<b>${money(r.total, false)}</b>` }], d.items,
    { foot: ['', '', '', '', '', 'Total', { num: true, html: money(d.sums.discount, false) }, { num: true, html: money(d.sums.total, false) }] }) + pager(d.total, st.page, st.size);
  };
  wireDates(el, (r) => { Object.assign(st, r, { page: 1 }); load(); });
  el.querySelector('[data-q]').oninput = debounce((e) => { st.q = e.target.value; st.page = 1; load(); }, 250);
  el.querySelector('[data-print]').onclick = () => window.print();
  el.addEventListener('click', (e) => { const t = e.target.closest('[data-page],[data-r]'); if (!t) return; if (t.dataset.page) { st.page = +t.dataset.page; load(); } else receipt(+t.dataset.r); });
  await load();
  return { refresh: load, modules: ['restaurant'] };
}

export async function inventory(el) {
  const load = async () => {
    const d = await api('/inventory');
    const cols = [{ label: 'Item', render: (r) => `<b>${esc(r.name)}</b>` }, { label: 'Code', key: 'barcode' }, { label: 'Category / Type', render: (r) => esc(r.category || r.type || '') },
      { label: 'Unit', key: 'unit' }, { label: 'Stock', num: true, render: (r) => `<b>${num(r.stock, 2)}</b>` }, { label: 'Reorder at', num: true, render: (r) => num(r.reorder_level) },
      { label: 'Status', render: (r) => r.low ? '<span class="badge bad">Low stock</span>' : '<span class="badge good">OK</span>' }];
    const low = d.menu.concat(d.store).filter((x) => x.low).length;
    el.innerHTML = `<div class="stack">${printHead('Inventory Information')}${low ? `<div class="alert warn">${icon('alert')} ${low} item(s) are at or below their reorder level.</div>` : ''}
      <div class="card"><div class="card-h"><h3>Restaurant menu stock</h3><div class="right"><button class="btn" data-print>${icon('print')} Print</button></div></div>${table(cols, d.menu)}</div>
      ${d.store.length ? `<div class="card"><div class="card-h"><h3>Store items (purchase)</h3></div>${table(cols, d.store)}</div>` : ''}</div>`;
    el.querySelector('[data-print]').onclick = () => window.print();
  };
  await load();
  return { refresh: load, modules: ['restaurant', 'purchase'] };
}

// =================================================================== PURCHASE
export async function purchaseForm(el, params, { kind = 'order' } = {}) {
  const [items, sups] = await Promise.all([api('/r/items', { query: { size: 500 } }), refOptions('suppliers', true)]);
  const lines = [{ item_id: '', qty: 1, price: 0 }];
  el.innerHTML = `<div class="card" style="max-width:1000px"><div class="card-h"><div><h3>${kind === 'direct' ? 'Direct Purchase' : 'New Purchase Order'}</h3>
    <div class="sub">${kind === 'direct' ? 'Goods received now — stock is added and the payment is recorded immediately.' : 'Order goods from a supplier. Stock is added when you mark the order received.'}</div></div></div>
    <div class="card-b stack"><div class="form-grid">
      <div class="field"><label>Supplier</label><select class="input" data-sup><option value="">— Choose —</option>${sups.map((s) => `<option value="${s.id}">${esc(s.label)}</option>`).join('')}</select></div>
      <div class="field"><label>Date</label><input class="input" type="date" data-date value="${today()}"></div>
      ${kind === 'direct' ? `<div class="field"><label>Paid by</label><select class="input" data-pay><option value="cash">Cash</option><option value="bank">Bank</option><option value="cheque">Cheque</option><option value="credit">On credit (pay later)</option></select></div>` : ''}
      <div class="field"><label>Notes</label><input class="input" data-notes></div></div>
      <div data-lines></div>
      <div class="row"><button class="btn" data-addline>${icon('plus')} Add line</button><div class="spacer"></div><b style="font-size:18px" data-total></b>
        <button class="btn primary" data-save>${icon('check')} ${kind === 'direct' ? 'Save purchase' : 'Create order'}</button></div></div></div>`;
  const draw = () => {
    el.querySelector('[data-lines]').innerHTML = `<div class="table-wrap"><table class="t"><thead><tr><th>#</th><th>Item</th><th class="num">Quantity</th><th class="num">Unit price</th><th class="num">Total</th><th></th></tr></thead><tbody>
      ${lines.map((l, i) => `<tr><td>${i + 1}</td><td><select class="input" data-l="${i}" data-k="item_id"><option value="">— Item —</option>${items.items.map((it) => `<option value="${it.id}" ${String(l.item_id) === String(it.id) ? 'selected' : ''}>${esc(it.name)}</option>`).join('')}</select></td>
        <td><input class="input num" type="number" data-l="${i}" data-k="qty" value="${l.qty}" style="max-width:110px;margin-left:auto"></td><td><input class="input num" type="number" data-l="${i}" data-k="price" value="${l.price}" style="max-width:130px;margin-left:auto"></td>
        <td class="num"><b>${money(l.qty * l.price, false)}</b></td><td><button class="btn sm ghost danger" data-rmline="${i}">${icon('trash')}</button></td></tr>`).join('')}</tbody></table></div>`;
    el.querySelector('[data-total]').textContent = 'Total ' + money(lines.reduce((a, l) => a + l.qty * l.price, 0));
  };
  el.addEventListener('change', (e) => {
    const t = e.target.closest('[data-l]'); if (!t) return;
    const l = lines[+t.dataset.l]; l[t.dataset.k] = t.dataset.k === 'item_id' ? t.value : +t.value;
    if (t.dataset.k === 'item_id') { const it = items.items.find((x) => String(x.id) === t.value); if (it) l.price = it.cost || 0; }
    draw();
  });
  el.addEventListener('click', async (e) => {
    if (e.target.closest('[data-addline]')) { lines.push({ item_id: '', qty: 1, price: 0 }); draw(); }
    const rm = e.target.closest('[data-rmline]'); if (rm) { lines.splice(+rm.dataset.rmline, 1); if (!lines.length) lines.push({ item_id: '', qty: 1, price: 0 }); draw(); }
    if (e.target.closest('[data-save]')) {
      try {
        const r = await api('/purchases', { method: 'POST', body: { kind, supplier_id: el.querySelector('[data-sup]').value, order_date: el.querySelector('[data-date]').value,
          notes: el.querySelector('[data-notes]').value, pay_method: el.querySelector('[data-pay]')?.value, items: lines } });
        toast(`${r.po_no} saved`, 'good'); location.hash = kind === 'direct' ? '#/purchase/history' : '#/purchase/pending';
      } catch (err) { fail(err); }
    }
  });
  draw();
  return { modules: [] };
}

export async function purchaseList(el, params, { status = '', title = 'Purchase Order History' } = {}) {
  const st = { status, page: 1, size: 25, frm: '', to: '' };
  el.innerHTML = `${printHead(title)}<div class="card"><div class="card-h"><div><h3>${title}</h3><div class="sub" data-sub></div></div>
    <div class="right"><button class="btn" data-print>${icon('print')} Print</button>${can('purchase', true) ? `<a class="btn primary" href="#/purchase/new">${icon('plus')} New order</a>` : ''}</div></div><div data-body></div></div>`;
  const load = async () => {
    const d = await api('/purchases', { query: st });
    el.querySelector('[data-sub]').textContent = `${num(d.total)} orders · ${money(d.sum)}`;
    el.querySelector('[data-body]').innerHTML = table([{ label: 'PO no.', render: (r) => `<button type="button" class="link" data-v="${r.id}">${esc(r.po_no)}</button>` }, { label: 'Date', render: (r) => fdate(r.order_date) },
      { label: 'Supplier', key: 'supplier' }, { label: 'Type', render: (r) => r.kind === 'direct' ? 'Direct' : 'Order' }, { label: 'Lines', num: true, key: 'lines' },
      { label: 'Total', num: true, render: (r) => money(r.total) }, { label: 'Status', render: (r) => badge(r.status) }, { label: 'Received', render: (r) => fdate(r.received_date) },
      { label: '', cls: 'actions', render: (r) => r.status === 'pending' && can('purchase', true) ? `<button class="btn sm good" data-recv="${r.id}">Receive</button> <button class="btn sm ghost danger" data-cancel="${r.id}">Cancel</button>` : '' }],
    d.items, { empty: status ? 'No pending orders 🎉' : 'No purchases yet' }) + pager(d.total, st.page, st.size);
  };
  el.querySelector('[data-print]').onclick = () => window.print();
  el.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-page],[data-v],[data-recv],[data-cancel]'); if (!t) return;
    if (t.dataset.page) { st.page = +t.dataset.page; load(); }
    if (t.dataset.v) {
      const po = await api(`/purchases/${t.dataset.v}`);
      modal({ title: `${po.po_no} · ${po.supplier || ''}`, wide: true, body: `<p class="muted" style="margin-top:0">${fdate(po.order_date)} · ${badge(po.status)} ${esc(po.notes || '')}</p>` +
        table([{ label: 'Item', key: 'name' }, { label: 'Qty', num: true, render: (i) => num(i.qty, 2) }, { label: 'Price', num: true, render: (i) => money(i.price) }, { label: 'Total', num: true, render: (i) => money(i.total) }], po.items,
          { foot: ['', '', 'Total', { num: true, html: money(po.total) }] }), actions: [{ label: 'Close' }] });
    }
    if (t.dataset.recv) modal({ title: 'Receive goods', body: `<p style="margin-top:0">Stock will be added for every line. How was it paid?</p><select class="input" name="pay"><option value="cash">Cash</option><option value="bank">Bank</option><option value="cheque">Cheque</option><option value="credit">On credit (pay later)</option></select>`,
      actions: [{ label: 'Cancel' }, { label: 'Mark received', cls: 'primary', onClick: async (close, ov) => { await api(`/purchases/${t.dataset.recv}/receive`, { method: 'POST', body: { pay_method: ov.querySelector('[name=pay]').value } }); close(); toast('Received — stock updated', 'good'); load(); } }] });
    if (t.dataset.cancel && await confirmBox('Cancel this purchase order?', { ok: 'Cancel order', danger: true })) { await api(`/purchases/${t.dataset.cancel}/cancel`, { method: 'POST' }).catch(fail); load(); }
  });
  await load();
  return { refresh: load, modules: ['purchase'] };
}
