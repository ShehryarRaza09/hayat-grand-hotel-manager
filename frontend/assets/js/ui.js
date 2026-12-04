// Reusable screen pieces: tables, forms, filters, the generic data screen, and charts.
import { S, api, esc, money, num, fdate, fdt, badge, icon, modal, toast, fail, confirmBox, can, today, monthStart, compact } from './core.js';

// ------------------------------------------------------------------ table
/** cols: [{key, label, num, render(row), sort}] */
export function table(cols, data, { foot, empty = 'Nothing here yet', rowAttr, sort } = {}) {
  if (!data.length) return `<div class="empty">${icon('list')}<div>${esc(empty)}</div></div>`;
  return `<div class="table-wrap"><table class="t"><thead><tr>${cols.map((c) =>
    `<th class="${c.num ? 'num' : ''} ${c.sort ? 'sortable' : ''}" ${c.sort ? `data-sort="${c.sort}"` : ''}>${esc(c.label)}${sort && c.sort && sort.replace('-', '') === c.sort ? (sort.startsWith('-') ? ' ↓' : ' ↑') : ''}</th>`).join('')}</tr></thead>
    <tbody>${data.map((r, i) => `<tr ${rowAttr ? rowAttr(r, i) : ''}>${cols.map((c) =>
      `<td class="${c.num ? 'num' : ''} ${c.cls || ''}">${c.render ? c.render(r, i) : esc(r[c.key] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody>
    ${foot ? `<tfoot><tr>${foot.map((f) => `<td class="${f && f.num ? 'num' : ''}">${f ? (f.html ?? esc(f)) : ''}</td>`).join('')}</tr></tfoot>` : ''}
  </table></div>`;
}

export function pager(total, page, size) {
  const pages = Math.max(1, Math.ceil(total / size));
  return `<div class="pager"><span>${num(total)} record${total === 1 ? '' : 's'} · page ${page} of ${pages}</span>
    <span class="row"><button class="btn sm" data-page="${page - 1}" ${page <= 1 ? 'disabled' : ''}>‹ Prev</button>
    <button class="btn sm" data-page="${page + 1}" ${page >= pages ? 'disabled' : ''}>Next ›</button></span></div>`;
}

export function dateFilter(frm, to, extra = '') {
  return `<div class="row no-print">
    <div class="field"><label>From</label><input class="input" type="date" name="frm" value="${frm}"></div>
    <div class="field"><label>To</label><input class="input" type="date" name="to" value="${to}"></div>
    ${extra}
    <div class="field"><label>&nbsp;</label><div class="tabs" data-quick>
      <button data-q="today">Today</button><button data-q="7">7 days</button><button data-q="month">This month</button><button data-q="year">This year</button></div></div>
  </div>`;
}
/** wire a dateFilter: calls cb({frm,to}) on change */
export function wireDates(root, cb) {
  const f = root.querySelector('[name=frm]'), t = root.querySelector('[name=to]');
  const go = () => cb({ frm: f.value, to: t.value });
  f.onchange = go; t.onchange = go;
  root.querySelectorAll('[data-q]').forEach((b) => b.onclick = () => {
    const q = b.dataset.q; t.value = today();
    f.value = q === 'today' ? today() : q === '7' ? new Date(Date.now() - 6 * 864e5).toISOString().slice(0, 10) : q === 'month' ? monthStart() : today().slice(0, 4) + '-01-01';
    go();
  });
}

export const printHead = (title, sub = '') => `<div class="print-head"><h2>${esc(S.settings.hotel_name)}</h2>
  <p>${esc(S.settings.address)}${S.settings.phone ? ' · Phone ' + esc(S.settings.phone) : ''}</p><h3>${esc(title)}</h3>${sub ? `<p>${esc(sub)}</p>` : ''}
  <p class="small">Printed ${new Date().toLocaleString()} by ${esc(S.me.full_name)}</p></div>`;

// ------------------------------------------------------------------ forms
const refCache = {};
export async function refOptions(res, fresh = false) {
  if (!refCache[res] || fresh) refCache[res] = await api(`/r/${res}/options`);
  return refCache[res];
}
export const clearRefCache = (res) => { delete refCache[res]; };

export async function fieldsHTML(fields, values = {}) {
  const out = [];
  for (const f of fields) {
    if (f.readonly) continue;
    const v = values[f.name] ?? f.default ?? '';
    const req = f.required ? 'required' : '';
    let input;
    if (f.type === 'select') {
      input = `<select class="input" name="${f.name}" ${req}><option value="">— Choose —</option>${f.options.map((o) => `<option ${String(v) === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
    } else if (f.type === 'ref') {
      const opts = await refOptions(f.ref).catch(() => []);
      input = `<select class="input" name="${f.name}" ${req}><option value="">— Choose —</option>${opts.map((o) => `<option value="${o.id}" ${String(v) === String(o.id) ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`;
    } else if (f.type === 'textarea') {
      input = `<textarea class="input" name="${f.name}" ${req}>${esc(v)}</textarea>`;
    } else {
      const type = { number: 'number', money: 'number', date: 'date', email: 'email', phone: 'tel' }[f.type] || 'text';
      input = `<input class="input" type="${type}" ${type === 'number' ? 'step="any"' : ''} name="${f.name}" value="${esc(v)}" ${req} autocomplete="off">`;
    }
    const hint = f.type === 'secret' ? `<span class="hint">Stored encrypted. ${S.me.role === 'admin' ? '' : 'Only the admin sees the full number.'}</span>` : '';
    out.push(`<div class="field ${f.type === 'textarea' ? 'full' : ''}"><label>${esc(f.label)}${f.required ? ' *' : ''}</label>${input}${hint}</div>`);
  }
  return `<div class="form-grid">${out.join('')}</div>`;
}
export const readForm = (root) => Object.fromEntries([...root.querySelectorAll('[name]')].map((i) => [i.name, i.type === 'checkbox' ? i.checked : i.value]));

export function cellFor(f, r) {
  const v = r[f.name];
  if (f.type === 'ref') return esc(r[f.name + '__label'] ?? '');
  if (f.type === 'money') return money(v);
  if (f.type === 'number') return num(v, 2);
  if (f.type === 'date') return v ? fdate(v) : '—';
  if (f.name === 'status' || f.type === 'select' && f.name === 'type') return f.name === 'status' ? badge(v) : esc(v);
  return esc(v ?? '');
}

// ------------------------------------------------------------------ generic data screen
export async function crudPage(el, name, opts = {}) {
  const meta = S.resources[name];
  if (!meta) { el.innerHTML = `<div class="alert bad">${icon('alert')} You don't have access to this section.</div>`; return; }
  const st = { q: '', page: 1, size: 25, sort: '' };
  const listFields = meta.fields.filter((f) => f.list !== false);
  el.innerHTML = `${printHead(meta.title)}<div class="card">
    <div class="card-h"><div><h3>${esc(meta.title)}</h3><div class="sub" data-count></div></div>
      <div class="right">
        <div class="search">${icon('search')}<input class="input" placeholder="Search…" data-q></div>
        <button class="btn" data-export>${icon('download')} CSV</button>
        <button class="btn" data-print>${icon('print')} Print</button>
        ${meta.can_edit ? `<button class="btn primary" data-new>${icon('plus')} New</button>` : ''}
      </div></div>
    <div data-body><div class="spin"></div></div></div>`;
  const body = el.querySelector('[data-body]');
  const load = async () => {
    try {
      const d = await api(`/r/${name}`, { query: { q: st.q, page: st.page, size: st.size, sort: st.sort } });
      el.querySelector('[data-count]').textContent = `${num(d.total)} total`;
      const cols = [{ label: '#', render: (r, i) => (st.page - 1) * st.size + i + 1 },
        ...listFields.map((f) => ({ label: f.label, sort: f.name, num: ['money', 'number'].includes(f.type), render: (r) => cellFor(f, r) })),
        { label: '', cls: 'actions', render: (r) => meta.can_edit ? `<button class="btn sm ghost" data-edit="${r.id}" title="Edit">${icon('edit')}</button><button class="btn sm ghost danger" data-del="${r.id}" title="Delete">${icon('trash')}</button>` : '' }];
      body.innerHTML = table(cols, d.items, { sort: st.sort, empty: st.q ? 'No matches' : `No ${meta.title.toLowerCase()} yet` }) + pager(d.total, st.page, st.size);
    } catch (e) { body.innerHTML = `<div class="alert bad">${esc(e.message)}</div>`; }
  };
  const edit = async (rec) => {
    const html = await fieldsHTML(meta.fields, rec || {});
    modal({
      title: rec ? `Edit ${meta.title}` : `New — ${meta.title}`, body: `<form>${html}</form>`,
      actions: [{ label: 'Cancel' }, { label: rec ? 'Save changes' : 'Create', cls: 'primary', onClick: async (close, root) => {
        const form = root.querySelector('form');
        if (!form.reportValidity()) return;
        const data = readForm(form);
        if (rec) await api(`/r/${name}/${rec.id}`, { method: 'PUT', body: data }); else await api(`/r/${name}`, { method: 'POST', body: data });
        clearRefCache(name); close(); toast(rec ? 'Saved' : 'Created', 'good'); load();
      } }],
    });
  };
  el.querySelector('[data-q]').oninput = debounce((e) => { st.q = e.target.value; st.page = 1; load(); }, 250);
  el.querySelector('[data-export]').onclick = () => window.open(`/api/r/${name}?export=1&q=${encodeURIComponent(st.q)}`);
  el.querySelector('[data-print]').onclick = () => window.print();
  el.querySelector('[data-new]')?.addEventListener('click', () => edit(null));
  el.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-edit],[data-del],[data-page],[data-sort]');
    if (!t) return;
    if (t.dataset.page) { st.page = +t.dataset.page; load(); }
    if (t.dataset.sort) { st.sort = st.sort === t.dataset.sort ? '-' + t.dataset.sort : t.dataset.sort; load(); }
    if (t.dataset.edit) edit(await api(`/r/${name}/${t.dataset.edit}`).catch(fail));
    if (t.dataset.del && await confirmBox('Delete this record? This cannot be undone.', { ok: 'Delete', danger: true })) {
      try { await api(`/r/${name}/${t.dataset.del}`, { method: 'DELETE' }); clearRefCache(name); toast('Deleted', 'good'); load(); } catch (err) { fail(err); }
    }
  });
  await load();
  return { refresh: load, modules: [meta.module] };
}

export function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

// ------------------------------------------------------------------ charts (SVG, no libraries)
function tipFor(wrap) {
  let tip = wrap.querySelector('.chart-tip');
  if (!tip) { tip = document.createElement('div'); tip.className = 'chart-tip hidden'; wrap.append(tip); }
  return tip;
}
const nice = (max) => { if (max <= 0) return 1; const p = 10 ** Math.floor(Math.log10(max)); const m = max / p; return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p; };

/** Line / area chart with crosshair tooltip. series: [{name, color, values}] labels: [] */
export function lineChart(wrap, { labels, series, fmt = (v) => num(v), height = 240, area = true, yMax }) {
  const W = Math.max(320, Math.round(wrap.clientWidth) || 760), H = height, L = 46, R = 12, T = 12, B = 26;
  const max = yMax ?? nice(Math.max(1, ...series.flatMap((s) => s.values)));
  const x = (i) => L + (labels.length < 2 ? 0 : i * (W - L - R) / (labels.length - 1));
  const y = (v) => T + (H - T - B) * (1 - v / max);
  const ticks = [0, .25, .5, .75, 1].map((f) => f * max);
  const step = Math.ceil(labels.length / 7);
  let svg = `<svg viewBox="0 0 ${W} ${H}" role="img">`;
  svg += ticks.map((t) => `<line class="grid-line" x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}"/><text class="axis-text" x="${L - 8}" y="${y(t) + 4}" text-anchor="end">${compact(t)}</text>`).join('');
  svg += labels.map((l, i) => i % step === 0 || i === labels.length - 1 ? `<text class="axis-text" x="${x(i)}" y="${H - 6}" text-anchor="middle">${esc(l)}</text>` : '').join('');
  series.forEach((s, si) => {
    const pts = s.values.map((v, i) => `${x(i)},${y(v)}`).join(' ');
    if (area) svg += `<defs><linearGradient id="g${si}${s.name.length}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${s.color}" stop-opacity=".22"/><stop offset="1" stop-color="${s.color}" stop-opacity="0"/></linearGradient></defs>
      <polygon points="${x(0)},${y(0)} ${pts} ${x(s.values.length - 1)},${y(0)}" fill="url(#g${si}${s.name.length})"/>`;
    svg += `<polyline points="${pts}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
  });
  svg += `<line class="xh" x1="0" x2="0" y1="${T}" y2="${H - B}" stroke="var(--text-3)" stroke-dasharray="3 3" visibility="hidden"/>`;
  svg += series.map((s, si) => `<circle class="dot${si}" r="5" fill="${s.color}" stroke="var(--surface)" stroke-width="2" visibility="hidden"/>`).join('');
  svg += `<rect x="${L}" y="${T}" width="${W - L - R}" height="${H - T - B}" fill="transparent" class="hit"/></svg>`;
  wrap.classList.add('chart');
  wrap.innerHTML = svg;
  const el = wrap.querySelector('svg'), tip = tipFor(wrap), xh = el.querySelector('.xh');
  el.querySelector('.hit').addEventListener('mousemove', (e) => {
    const r = el.getBoundingClientRect(); const px = (e.clientX - r.left) * W / r.width;
    const i = Math.max(0, Math.min(labels.length - 1, Math.round((px - L) / ((W - L - R) / Math.max(1, labels.length - 1)))));
    xh.setAttribute('x1', x(i)); xh.setAttribute('x2', x(i)); xh.setAttribute('visibility', 'visible');
    series.forEach((s, si) => { const d = el.querySelector('.dot' + si); d.setAttribute('cx', x(i)); d.setAttribute('cy', y(s.values[i])); d.setAttribute('visibility', 'visible'); });
    tip.innerHTML = `<b>${esc(labels[i])}</b>` + series.map((s) => `<div class="r"><span><i style="background:${s.color}"></i> ${esc(s.name)}</span><b>${fmt(s.values[i])}</b></div>`).join('');
    tip.classList.remove('hidden'); tip.style.left = (x(i) / W * r.width) + 'px'; tip.style.top = (Math.min(...series.map((s) => y(s.values[i]))) / H * r.height) + 'px';
  });
  el.querySelector('.hit').addEventListener('mouseleave', () => { tip.classList.add('hidden'); xh.setAttribute('visibility', 'hidden'); el.querySelectorAll('circle').forEach((c) => c.setAttribute('visibility', 'hidden')); });
}

/** Vertical bars (single series or stacked) with per-bar tooltip. */
export function barChart(wrap, { labels, series, fmt = (v) => num(v), height = 240 }) {
  const W = Math.max(320, Math.round(wrap.clientWidth) || 760), H = height, L = 46, R = 8, T = 12, B = 26;
  const totals = labels.map((_, i) => series.reduce((a, s) => a + (s.values[i] || 0), 0));
  const max = nice(Math.max(1, ...totals));
  const bw = (W - L - R) / labels.length, barW = Math.max(3, Math.min(28, bw * 0.62));
  const y = (v) => T + (H - T - B) * (1 - v / max);
  const step = Math.ceil(labels.length / Math.max(4, Math.floor(W / 64)));
  let svg = `<svg viewBox="0 0 ${W} ${H}" role="img">`;
  svg += [0, .25, .5, .75, 1].map((f) => f * max).map((t) => `<line class="grid-line" x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}"/><text class="axis-text" x="${L - 8}" y="${y(t) + 4}" text-anchor="end">${compact(t)}</text>`).join('');
  labels.forEach((l, i) => {
    const cx = L + bw * i + bw / 2; let base = 0;
    series.forEach((s, si) => {
      const v = s.values[i] || 0; if (!v) return;
      const y1 = y(base + v), y0 = y(base), h = Math.max(1, y0 - y1 - (si ? 2 : 0));
      const top = si === series.length - 1 || series.slice(si + 1).every((n) => !n.values[i]);
      svg += top ? `<path d="M${cx - barW / 2},${y0 - (si ? 2 : 0)} v${-(h - 4)} q0,-4 4,-4 h${barW - 8} q4,0 4,4 v${h - 4} z" fill="${s.color}"/>` : `<rect x="${cx - barW / 2}" y="${y1}" width="${barW}" height="${h}" fill="${s.color}"/>`;
      base += v;
    });
    if (i % step === 0) svg += `<text class="axis-text" x="${cx}" y="${H - 6}" text-anchor="middle">${esc(l)}</text>`;
    svg += `<rect data-i="${i}" x="${L + bw * i}" y="${T}" width="${bw}" height="${H - T - B}" fill="transparent"/>`;
  });
  svg += '</svg>';
  wrap.classList.add('chart'); wrap.innerHTML = svg;
  const el = wrap.querySelector('svg'), tip = tipFor(wrap);
  el.querySelectorAll('[data-i]').forEach((hit) => {
    hit.addEventListener('mouseenter', () => {
      const i = +hit.dataset.i, r = el.getBoundingClientRect();
      tip.innerHTML = `<b>${esc(labels[i])}</b>` + series.map((s) => `<div class="r"><span><i style="background:${s.color}"></i> ${esc(s.name)}</span><b>${fmt(s.values[i] || 0)}</b></div>`).join('') +
        (series.length > 1 ? `<div class="r" style="border-top:1px solid var(--border);margin-top:4px;padding-top:4px"><span>Total</span><b>${fmt(totals[i])}</b></div>` : '');
      tip.classList.remove('hidden'); tip.style.left = ((L + bw * i + bw / 2) / W * r.width) + 'px'; tip.style.top = (y(totals[i]) / H * r.height) + 'px';
    });
    hit.addEventListener('mouseleave', () => tip.classList.add('hidden'));
  });
}

/** Horizontal bar list — ranked categories with values. items: [{label, value, color?}] */
export function barList(items, fmt = (v) => num(v), color = 'var(--series-1)') {
  const max = Math.max(1, ...items.map((i) => i.value));
  if (!items.length) return '<div class="empty">No data for this period</div>';
  return `<div class="bar-list">${items.map((i) => `<div class="bl" title="${esc(i.label)}: ${esc(fmt(i.value))}"><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(i.label)}</span>
    <div class="track"><div class="fill" style="width:${(i.value / max * 100).toFixed(1)}%;background:${i.color || color}"></div></div><b class="num">${fmt(i.value)}</b></div>`).join('')}</div>`;
}

/** Single-value progress ring (e.g. occupancy %) */
export function ring(pct, label, color = 'var(--primary)', size = 150) {
  const r = 58, c = 2 * Math.PI * r, off = c * (1 - Math.min(100, pct) / 100);
  return `<div class="ring" style="width:${size}px;height:${size}px;margin:auto"><svg viewBox="0 0 140 140" width="${size}" height="${size}">
    <circle cx="70" cy="70" r="${r}" fill="none" stroke="var(--surface-3)" stroke-width="12"/>
    <circle cx="70" cy="70" r="${r}" fill="none" stroke="${color}" stroke-width="12" stroke-linecap="round" stroke-dasharray="${c}" stroke-dashoffset="${off}" transform="rotate(-90 70 70)"/></svg>
    <b>${pct}%</b></div><div class="muted small" style="text-align:center;margin-top:6px">${esc(label)}</div>`;
}

export { fdt };

// ------------------------------------------------------------------ dashboard helpers
export const SERIES = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)', 'var(--series-4)', 'var(--series-5)', 'var(--series-6)'];

/** Tiny trend line for KPI cards (single series, no axes). */
export function sparkline(values, color = 'var(--series-1)', w = 120, h = 36) {
  if (!values || values.length < 2) return '';
  const max = Math.max(...values), min = Math.min(...values), span = max - min || 1;
  const x = (i) => (i * (w - 4) / (values.length - 1)) + 2, y = (v) => h - 4 - (v - min) / span * (h - 8);
  const pts = values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const id = 'sp' + Math.random().toString(36).slice(2, 8);
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
    <defs><linearGradient id="${id}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${color}" stop-opacity=".28"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs>
    <polygon points="2,${h} ${pts} ${w - 2},${h}" fill="url(#${id})"/><polyline points="${pts}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>
    <circle cx="${x(values.length - 1)}" cy="${y(values[values.length - 1])}" r="3" fill="${color}" stroke="var(--surface)" stroke-width="1.5"/></svg>`;
}

/** 100% share bar with legend (for mixes like booking source or payment method). */
export function segmentBar(items, fmt = (v) => num(v)) {
  const total = items.reduce((a, i) => a + (i.value || 0), 0);
  if (!total) return '<div class="empty" style="padding:24px">No data for this period</div>';
  return `<div class="seg">${items.map((i, k) => `<span style="flex:${i.value};background:${SERIES[k % SERIES.length]}" title="${esc(i.label)}: ${esc(fmt(i.value))} (${Math.round(i.value / total * 100)}%)"></span>`).join('')}</div>
    <div class="seg-legend">${items.map((i, k) => `<div><i style="background:${SERIES[k % SERIES.length]}"></i><span>${esc(i.label)}</span><b>${fmt(i.value)}</b><em>${Math.round(i.value / total * 100)}%</em></div>`).join('')}</div>`;
}

/** Animate numbers in elements carrying data-count="<number>" (formatter by data-fmt key). */
export function countUp(root, fmts) {
  root.querySelectorAll('[data-count]').forEach((el) => {
    const end = +el.dataset.count, f = fmts[el.dataset.fmt] || ((v) => num(v)), t0 = performance.now(), dur = 700;
    const step = (t) => { const p = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - p, 3); el.textContent = f(end * e); if (p < 1) requestAnimationFrame(step); };
    requestAnimationFrame(step);
  });
}
