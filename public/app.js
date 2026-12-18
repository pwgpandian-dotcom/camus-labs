// POS Admin desktop app. Plain JavaScript, no build step.
// Talks to the same server it is loaded from (/api) and listens to /realtime for live updates.
'use strict';
const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rs = (p) => '₹' + (Number(p || 0) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const toPaise = (v) => Math.round(parseFloat(v || '0') * 100);
const today = () => new Date().toLocaleDateString('en-CA');
const daysAgo = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d.toLocaleDateString('en-CA'); };

const S = { token: localStorage.getItem('pos.token'), user: null, outlets: [], outlet: localStorage.getItem('pos.outlet') || '', ws: null, live: [] };

function toast(msg, err) {
  const d = document.createElement('div'); d.textContent = msg; if (err) d.className = 'err';
  $('#toast').append(d); setTimeout(() => d.remove(), 3500);
}

async function api(path, opts = {}) {
  const headers = { ...(opts.body && !(opts.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}), ...(S.token ? { Authorization: 'Bearer ' + S.token } : {}) };
  const res = await fetch('/api' + path, { ...opts, headers, body: opts.body && !(opts.body instanceof FormData) ? JSON.stringify(opts.body) : opts.body });
  if (res.status === 401 && S.token) { logout(); throw new Error('Session expired, please login again'); }
  if (res.status === 204) return null;
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('json') ? await res.json() : await res.text();
  if (!res.ok) throw new Error((data && data.error) + (data && data.details ? ': ' + data.details.map(d => `${d.field} ${d.message}`).join(', ') : ''));
  return data;
}
const q = (o) => { const p = new URLSearchParams(); for (const [k, v] of Object.entries(o)) if (v !== '' && v != null) p.set(k, v); const s = p.toString(); return s ? '?' + s : ''; };

const isOwner = () => S.user?.role === 'owner';
const isMgr = () => ['owner', 'manager'].includes(S.user?.role);
const hq = () => !S.user?.outlet_id;
const curOutlet = () => (hq() ? S.outlet : String(S.user.outlet_id));

function logout() {
  localStorage.removeItem('pos.token'); S.token = null; S.user = null;
  if (S.ws) { S.ws.onclose = null; S.ws.close(); S.ws = null; }
  location.hash = ''; render();
}

// ---------- realtime ----------
function connectLive() {
  if (S.ws || !S.token) return;
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/realtime?token=${encodeURIComponent(S.token)}`);
  S.ws = ws;
  ws.onopen = () => { const d = $('#livedot'); if (d) d.classList.add('on'); };
  ws.onmessage = (m) => {
    const ev = JSON.parse(m.data);
    if (ev.type === 'hello') return;
    S.live.unshift(ev); S.live = S.live.slice(0, 50);
    const name = S.outlets.find(o => o.id === ev.outlet_id)?.name || '';
    if (ev.type === 'order.created') toast(`New bill ${ev.data.invoice_no} · ${name} · ${rs(ev.data.total)}`);
    const feed = $('#feed'); if (feed) feed.innerHTML = feedHtml();
    if (route() === 'dashboard' && ev.type.startsWith('order')) clearTimeout(S.reload), S.reload = setTimeout(() => pages.dashboard(), 800);
  };
  ws.onclose = () => { S.ws = null; const d = $('#livedot'); if (d) d.classList.remove('on'); setTimeout(connectLive, 3000); };
}
function feedHtml() {
  if (!S.live.length) return '<div class="mut">Waiting for live activity…</div>';
  return S.live.map(ev => {
    const o = S.outlets.find(x => x.id === ev.outlet_id)?.name || '';
    const t = new Date(ev.at).toLocaleTimeString();
    if (ev.type === 'stock.changed') return `<div>${t} · ${esc(o)} · stock ${ev.data.change > 0 ? '+' : ''}${ev.data.change} (product #${ev.data.product_id}, now ${ev.data.stock})</div>`;
    return `<div>${t} · ${esc(o)} · <b>${esc(ev.data.invoice_no)}</b> ${rs(ev.data.total)} <span class="pill ${ev.data.status}">${ev.data.status}</span></div>`;
  }).join('');
}

// ---------- layout ----------
const MENU = [
  ['dashboard', 'Dashboard', () => true],
  ['billing', 'Billing (POS)', () => true],
  ['orders', 'Bills / Orders', () => true],
  ['products', 'Products & Stock', () => true],
  ['transfers', 'Stock Transfer', isMgr],
  ['customers', 'Customers', () => true],
  ['outlets', 'Outlets', isOwner],
  ['staff', 'Staff', isMgr],
  ['apikeys', 'API Keys', isOwner],
  ['audit', 'Audit Log', isOwner],
  ['settings', 'Settings', isOwner],
];
const route = () => (location.hash.slice(2) || 'dashboard').split('?')[0];

function outletPicker(allLabel = 'All outlets') {
  if (!hq()) return `<span class="pill">${esc(S.user.outlet_name)}</span>`;
  return `<select id="outletSel">${allLabel ? `<option value="">${allLabel}</option>` : ''}${S.outlets.map(o => `<option value="${o.id}" ${String(o.id) === S.outlet ? 'selected' : ''}>${esc(o.name)}</option>`).join('')}</select>`;
}
function bindOutletPicker(cb) {
  const s = $('#outletSel'); if (!s) return;
  s.onchange = () => { S.outlet = s.value; localStorage.setItem('pos.outlet', s.value); cb(); };
}

function shell(title, tools, body) {
  const r = route();
  $('#app').innerHTML = `<div class="layout"><nav>
    <div class="brand">${esc(S.user.store_name)}<small>${esc(S.user.name)} · ${S.user.role}${S.user.outlet_name ? ' · ' + esc(S.user.outlet_name) : ' · Head office'}</small></div>
    ${MENU.filter(m => m[2]()).map(m => `<a href="#/${m[0]}" class="${r === m[0] ? 'on' : ''}">${m[1]}</a>`).join('')}
    <div class="sp"></div><a href="#" id="logout">Logout</a></nav>
    <main><header class="top"><h1>${title}</h1>${tools || ''}</header><div id="page">${body || '<p class="mut">Loading…</p>'}</div></main></div>`;
  $('#logout').onclick = (e) => { e.preventDefault(); logout(); };
}
const page = (html) => { $('#page').innerHTML = html; };
function modal(html) {
  const m = document.createElement('div'); m.className = 'modal'; m.innerHTML = `<div>${html}<div class="row" style="margin-top:12px;justify-content:flex-end"><button class="btn sec" data-close>Close</button></div></div>`;
  m.onclick = (e) => { if (e.target === m || e.target.hasAttribute('data-close')) m.remove(); };
  document.body.append(m); return m;
}
async function showReceipt(id) {
  const txt = await api(`/orders/${id}/receipt`);
  const m = modal(`<pre class="receipt" id="rcpt">${esc(txt)}</pre><div class="row" style="justify-content:center;margin-top:10px"><button class="btn" id="prt">Print</button></div>`);
  $('#prt', m).onclick = () => { const w = window.open('', '_blank', 'width=320,height=600'); w.document.write(`<pre style="font:12px monospace">${esc(txt)}</pre>`); w.print(); w.close(); };
}
function formObj(form) { return Object.fromEntries(new FormData(form).entries()); }
const guard = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, true); } };

// ---------- pages ----------
const pages = {};

pages.dashboard = guard(async () => {
  shell('Dashboard', `${outletPicker()} <span class="mut"><span class="dot" id="livedot"></span>Live</span>`);
  if (S.ws?.readyState === 1) $('#livedot').classList.add('on');
  bindOutletPicker(pages.dashboard);
  if (!isMgr()) { page(`<div class="card"><h2>Live activity</h2><div class="feed" id="feed">${feedHtml()}</div></div>`); return; }
  const o = curOutlet();
  const [sum, outlets, daily, low] = await Promise.all([
    api('/reports/summary' + q({ outlet_id: o })),
    api('/reports/outlets' + q({ outlet_id: o })),
    api('/reports/daily' + q({ outlet_id: o, from: daysAgo(13), to: today() })),
    api('/reports/low-stock' + q({ outlet_id: o })),
  ]);
  const max = Math.max(1, ...daily.map(d => d.revenue));
  const byDay = Object.fromEntries(daily.map(d => [d.day, d]));
  const days = Array.from({ length: 14 }, (_, i) => daysAgo(13 - i));
  page(`<div class="tiles">
      <div class="tile"><div class="l">Today's sales</div><div class="v">${rs(sum.revenue)}</div></div>
      <div class="tile"><div class="l">Bills</div><div class="v">${sum.orders}</div></div>
      <div class="tile"><div class="l">Average bill</div><div class="v">${rs(sum.avg_bill)}</div></div>
      <div class="tile"><div class="l">Gross profit</div><div class="v">${rs(sum.gross_profit)}</div></div>
      <div class="tile"><div class="l">Tax collected</div><div class="v">${rs(sum.tax)}</div></div>
      <div class="tile"><div class="l">Refunds</div><div class="v">${sum.refunds.count} · ${rs(sum.refunds.amount)}</div></div>
    </div>
    <div class="card"><h2>Last 14 days</h2><div class="bars">${days.map(d => `<div title="${d}: ${rs(byDay[d]?.revenue)}" style="height:${((byDay[d]?.revenue || 0) / max) * 100}%"><span>${d.slice(8)}</span></div>`).join('')}</div><br></div>
    <div class="pos" style="grid-template-columns:1fr 1fr">
      <div class="card"><h2>Outlets today</h2><table><tr><th>Outlet</th><th class="n">Bills</th><th class="n">Sales</th><th class="n">Avg</th></tr>
        ${outlets.map(x => `<tr><td>${esc(x.name)} <span class="mut">${esc(x.code)}</span></td><td class="n">${x.orders}</td><td class="n">${rs(x.revenue)}</td><td class="n">${rs(x.avg_bill)}</td></tr>`).join('')}</table>
        <h2 style="margin-top:16px">Payments today</h2><table>${sum.payments_by_method.map(p => `<tr><td>${p.method.toUpperCase()}</td><td class="n">${rs(p.amount)}</td></tr>`).join('') || '<tr><td class="mut">No payments yet</td></tr>'}</table></div>
      <div class="card"><h2>Live activity</h2><div class="feed" id="feed">${feedHtml()}</div>
        <h2 style="margin-top:16px">Low stock (${low.length})</h2><table>${low.slice(0, 8).map(l => `<tr><td>${esc(l.name)}</td><td class="mut">${esc(l.outlet_name)}</td><td class="n low">${l.stock}</td></tr>`).join('') || '<tr><td class="mut">All good 👍</td></tr>'}</table></div>
    </div>`);
});

pages.billing = guard(async () => {
  shell('Billing', outletPicker(''));
  if (hq() && !S.outlet && S.outlets[0]) { S.outlet = String(S.outlets[0].id); }
  if (hq()) { $('#outletSel').value = S.outlet; bindOutletPicker(pages.billing); }
  const cart = new Map();
  const products = await api('/products' + q({ outlet_id: curOutlet() }));
  page(`<div class="pos"><div><div class="row" style="margin-bottom:12px"><input id="search" placeholder="Search name / scan barcode" style="flex:1" autofocus></div><div class="grid" id="grid"></div></div>
    <div class="card"><h2>Current bill</h2><table class="cart" id="cart"></table>
      <div class="row" style="margin-top:10px"><label>Discount (₹)<input id="disc" type="number" min="0" step="0.01" value="0" style="width:90px"></label>
      <label>Customer phone<input id="cphone" placeholder="optional" style="width:130px"></label></div>
      <p class="total" id="tot">₹0.00</p>
      <div class="row"><label>Payment<select id="method"><option value="cash">Cash</option><option value="upi">UPI</option><option value="card">Card</option><option value="wallet">Wallet</option></select></label>
      <label>Amount received (₹)<input id="recv" type="number" step="0.01" style="width:110px" placeholder="= total"></label></div>
      <div class="row" style="margin-top:12px"><button class="btn" id="pay" style="flex:1">Complete bill</button><button class="btn sec" id="clear">Clear</button></div></div></div>`);
  const draw = (list) => { $('#grid').innerHTML = list.map(p => `<button class="prod" data-id="${p.id}">${p.image_url ? `<img src="${esc(p.image_url)}" alt="">` : ''}<b>${esc(p.name)}</b><span>${rs(p.price)} · ${p.track_stock ? 'stock ' + p.stock : '∞'}</span></button>`).join('') || '<p class="mut">No products</p>'; };
  const totals = () => {
    let sub = 0, tax = 0;
    for (const { p, qty } of cart.values()) { const lt = p.price * qty; sub += lt; tax += Math.round(lt * p.tax_rate / 100); }
    return { sub, tax, total: Math.max(0, sub + tax - toPaise($('#disc').value)) };
  };
  const drawCart = () => {
    $('#cart').innerHTML = [...cart.values()].map(({ p, qty }) => `<tr><td>${esc(p.name)}</td><td><button class="btn sec sm" data-dec="${p.id}">−</button> ${qty} <button class="btn sec sm" data-inc="${p.id}">+</button></td><td class="n">${rs(p.price * qty)}</td></tr>`).join('') || '<tr><td class="mut">Tap a product to add</td></tr>';
    const t = totals(); $('#tot').textContent = rs(t.total) + (t.tax ? ` (incl. tax ${rs(t.tax)})` : '');
  };
  const add = (id, d = 1) => { const p = products.find(x => x.id === id); const c = cart.get(id) || { p, qty: 0 }; c.qty += d; if (c.qty <= 0) cart.delete(id); else cart.set(id, c); drawCart(); };
  draw(products); drawCart();
  $('#grid').onclick = (e) => { const b = e.target.closest('[data-id]'); if (b) add(Number(b.dataset.id)); };
  $('#cart').onclick = (e) => { if (e.target.dataset.inc) add(Number(e.target.dataset.inc)); if (e.target.dataset.dec) add(Number(e.target.dataset.dec), -1); };
  $('#disc').oninput = drawCart;
  $('#search').oninput = (e) => { const s = e.target.value.toLowerCase(); draw(products.filter(p => p.name.toLowerCase().includes(s) || p.barcode === e.target.value || p.sku === e.target.value)); };
  $('#search').onkeydown = (e) => { if (e.key === 'Enter') { const p = products.find(x => x.barcode === e.target.value || x.sku === e.target.value); if (p) { add(p.id); e.target.value = ''; draw(products); } } };
  $('#clear').onclick = () => { cart.clear(); drawCart(); };
  $('#pay').onclick = guard(async () => {
    if (!cart.size) return toast('Add items first', true);
    const t = totals();
    let customer_id;
    const phone = $('#cphone').value.trim();
    if (phone) {
      const found = (await api('/customers' + q({ search: phone }))).find(c => c.phone === phone);
      customer_id = found ? found.id : (await api('/customers', { method: 'POST', body: { name: 'Customer ' + phone.slice(-4), phone } })).id;
    }
    const amount = $('#recv').value ? toPaise($('#recv').value) : t.total;
    if (amount < t.total && !confirm(`Received ${rs(amount)} is less than total ${rs(t.total)}. Save as PENDING (unpaid) bill?`)) return;
    $('#pay').disabled = true;
    try {
      const o = await api('/orders', { method: 'POST', body: {
        outlet_id: hq() ? Number(S.outlet) : undefined, customer_id, discount: toPaise($('#disc').value),
        items: [...cart.values()].map(c => ({ product_id: c.p.id, quantity: c.qty })),
        payments: amount > 0 ? [{ method: $('#method').value, amount }] : [] } });
      toast(`Saved ${o.invoice_no}` + (o.change_due ? ` · give change ${rs(o.change_due)}` : ''));
      await showReceipt(o.id);
      pages.billing();
    } finally { $('#pay') && ($('#pay').disabled = false); }
  });
});

pages.orders = guard(async () => {
  shell('Bills / Orders', outletPicker());
  bindOutletPicker(pages.orders);
  const f = S.of || (S.of = { from: daysAgo(6), to: today(), status: '', search: '' });
  page(`<div class="card"><div class="row" style="margin-bottom:12px"><label>From<input type="date" id="from" value="${f.from}"></label><label>To<input type="date" id="to" value="${f.to}"></label>
    <label>Status<select id="status">${['', 'paid', 'pending', 'refunded', 'cancelled'].map(s => `<option ${s === f.status ? 'selected' : ''} value="${s}">${s || 'Any'}</option>`).join('')}</select></label>
    <label>Bill no.<input id="search" value="${esc(f.search)}" placeholder="MDU-0001"></label><button class="btn" id="go">Filter</button></div><div id="list">Loading…</div></div>`);
  $('#go').onclick = () => { Object.assign(f, { from: $('#from').value, to: $('#to').value, status: $('#status').value, search: $('#search').value }); pages.orders(); };
  const list = await api('/orders' + q({ ...f, outlet_id: curOutlet(), limit: 200 }));
  $('#list').innerHTML = `<table><tr><th>Bill</th><th>Time</th><th>Outlet</th><th>Cashier</th><th>Customer</th><th class="n">Total</th><th>Status</th><th></th></tr>
    ${list.map(o => `<tr><td><b>${esc(o.invoice_no)}</b></td><td class="mut">${new Date(o.created_at).toLocaleString()}</td><td>${esc(o.outlet_name)}</td><td>${esc(o.cashier_name || o.source)}</td><td>${esc(o.customer_name || '')}</td>
      <td class="n">${rs(o.total)}</td><td><span class="pill ${o.status}">${o.status}</span></td>
      <td><button class="btn sec sm" data-r="${o.id}">Receipt</button> ${o.status === 'paid' && isMgr() ? `<button class="btn red sm" data-ref="${o.id}">Refund</button>` : ''}${o.status === 'pending' ? `<button class="btn red sm" data-can="${o.id}">Cancel</button>` : ''}</td></tr>`).join('')}</table>
    ${list.length ? '' : '<p class="mut">No bills in this range</p>'}`;
  $('#list').onclick = guard(async (e) => {
    const d = e.target.dataset;
    if (d.r) await showReceipt(d.r);
    if (d.ref && confirm('Refund this bill? Stock will be added back.')) { await api(`/orders/${d.ref}/refund`, { method: 'POST' }); toast('Refunded'); pages.orders(); }
    if (d.can && confirm('Cancel this bill?')) { await api(`/orders/${d.can}/cancel`, { method: 'POST' }); toast('Cancelled'); pages.orders(); }
  });
});

pages.products = guard(async () => {
  shell('Products & Stock', `${outletPicker()} ${isMgr() ? '<button class="btn" id="addP">+ Product</button> <button class="btn sec" id="addC">+ Category</button>' : ''}`);
  bindOutletPicker(pages.products);
  const [list, cats] = await Promise.all([api('/products' + q({ outlet_id: curOutlet(), include_inactive: true })), api('/categories')]);
  page(`<div class="card"><div class="row" style="margin-bottom:10px"><input id="flt" placeholder="Filter…"><label style="flex-direction:row;align-items:center"><input type="checkbox" id="lowOnly"> low stock only</label></div>
    <table id="tbl"></table></div>`);
  const draw = () => {
    const s = $('#flt').value.toLowerCase(), lo = $('#lowOnly').checked;
    $('#tbl').innerHTML = `<tr><th></th><th>Name</th><th>Category</th><th>SKU / Barcode</th><th class="n">Price</th><th class="n">GST %</th><th class="n">Stock ${curOutlet() ? '' : '(all)'}</th><th></th></tr>` +
      list.filter(p => p.name.toLowerCase().includes(s) && (!lo || (p.track_stock && p.stock <= p.low_stock_alert))).map(p => `<tr style="${p.active ? '' : 'opacity:.5'}">
      <td>${p.image_url ? `<img src="${esc(p.image_url)}" style="width:36px;height:36px;object-fit:cover;border-radius:6px">` : ''}</td>
      <td><b>${esc(p.name)}</b>${p.active ? '' : ' <span class="pill">inactive</span>'}</td><td>${esc(p.category_name || '')}</td><td class="mut">${esc(p.sku || '')} ${esc(p.barcode || '')}</td>
      <td class="n">${rs(p.price)}${p.price !== p.base_price ? ' <span class="pill">outlet price</span>' : ''}</td><td class="n">${p.tax_rate}</td>
      <td class="n ${p.track_stock && p.stock <= p.low_stock_alert ? 'low' : ''}">${p.track_stock ? p.stock : '∞'}</td>
      <td>${isMgr() ? `<button class="btn sec sm" data-e="${p.id}">Edit</button> <button class="btn sec sm" data-s="${p.id}">Stock</button>` : ''}</td></tr>`).join('');
  };
  draw(); $('#flt').oninput = draw; $('#lowOnly').onchange = draw;
  const catOpts = (sel) => `<option value="">—</option>` + cats.map(c => `<option value="${c.id}" ${c.id === sel ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
  const productForm = (p = {}) => `<form id="pf" class="row" style="flex-direction:column;align-items:stretch;min-width:380px">
    <label>Name<input name="name" required value="${esc(p.name)}"></label><label>Category<select name="category_id">${catOpts(p.category_id)}</select></label>
    <div class="row"><label>Price (₹)<input name="price" type="number" step="0.01" required value="${p.base_price != null ? p.base_price / 100 : ''}"></label><label>Cost (₹)<input name="cost" type="number" step="0.01" value="${p.cost != null ? p.cost / 100 : ''}"></label><label>GST %<input name="tax_rate" type="number" step="0.01" value="${p.tax_rate ?? 0}" style="width:80px"></label></div>
    <div class="row"><label>SKU<input name="sku" value="${esc(p.sku)}"></label><label>Barcode<input name="barcode" value="${esc(p.barcode)}"></label><label>Low stock alert<input name="low_stock_alert" type="number" value="${p.low_stock_alert ?? 5}" style="width:80px"></label></div>
    ${p.id ? `<label>Image<input type="file" name="image" accept="image/png,image/jpeg,image/webp"></label><label style="flex-direction:row;gap:6px"><input type="checkbox" name="active" ${p.active ? 'checked' : ''}> Active</label>` :
    `<label>Opening stock in ${curOutlet() ? esc(S.outlets.find(o => String(o.id) === curOutlet())?.name) : 'first outlet'}<input name="stock" type="number" min="0" value="0"></label>`}
    <button class="btn">Save</button></form>`;
  const body = (fd) => ({ name: fd.name, category_id: fd.category_id ? Number(fd.category_id) : null, price: toPaise(fd.price), cost: toPaise(fd.cost),
    tax_rate: Number(fd.tax_rate || 0), sku: fd.sku || null, barcode: fd.barcode || null, low_stock_alert: Number(fd.low_stock_alert || 0) });
  if ($('#addP')) $('#addP').onclick = () => {
    const m = modal('<h2>New product</h2>' + productForm());
    $('#pf', m).onsubmit = guard(async (e) => { e.preventDefault(); const fd = formObj(e.target); const qty = Number(fd.stock || 0);
      const outletId = Number(curOutlet() || S.outlets[0]?.id);
      await api('/products', { method: 'POST', body: { ...body(fd), stock: qty > 0 ? [{ outlet_id: outletId, quantity: qty }] : undefined } });
      m.remove(); toast('Product added'); pages.products(); });
  };
  if ($('#addC')) $('#addC').onclick = guard(async () => { const n = prompt('Category name'); if (n) { await api('/categories', { method: 'POST', body: { name: n } }); toast('Category added'); pages.products(); } });
  $('#tbl').onclick = guard(async (e) => {
    const d = e.target.dataset;
    if (d.e) {
      const p = await api(`/products/${d.e}`);
      const m = modal(`<h2>Edit ${esc(p.name)}</h2>` + productForm({ ...p, base_price: p.price }) +
        (isOwner() ? `<h2 style="margin-top:16px">Price per outlet</h2><table>${p.outlets.map(o => `<tr><td>${esc(o.outlet_name)}</td><td><input type="number" step="0.01" data-op="${o.outlet_id}" placeholder="${p.price / 100}" value="${o.price_override != null ? o.price_override / 100 : ''}" style="width:100px"></td></tr>`).join('')}</table><button class="btn sec sm" id="saveOp">Save outlet prices</button>` : ''));
      $('#pf', m).onsubmit = guard(async (ev) => { ev.preventDefault(); const fd = formObj(ev.target);
        await api(`/products/${p.id}`, { method: 'PATCH', body: { ...body(fd), active: !!fd.active } });
        const file = ev.target.image.files[0];
        if (file) { const f = new FormData(); f.append('image', file); await api(`/products/${p.id}/image`, { method: 'POST', body: f }); }
        m.remove(); toast('Saved'); pages.products(); });
      if ($('#saveOp', m)) $('#saveOp', m).onclick = guard(async () => {
        for (const inp of m.querySelectorAll('[data-op]')) await api(`/products/${p.id}/outlet-price`, { method: 'PUT', body: { outlet_id: Number(inp.dataset.op), price_override: inp.value === '' ? null : toPaise(inp.value) } });
        toast('Outlet prices saved'); });
    }
    if (d.s) {
      const p = await api(`/products/${d.s}`);
      const hist = await api(`/products/${d.s}/stock-history` + q({ outlet_id: curOutlet() }));
      const m = modal(`<h2>Stock · ${esc(p.name)}</h2><table>${p.outlets.map(o => `<tr><td>${esc(o.outlet_name)}</td><td class="n"><b>${o.stock}</b></td></tr>`).join('')}</table>
        <form id="sf" class="row" style="margin-top:12px"><label>Outlet<select name="outlet_id">${p.outlets.map(o => `<option value="${o.outlet_id}" ${String(o.outlet_id) === curOutlet() ? 'selected' : ''}>${esc(o.outlet_name)}</option>`).join('')}</select></label>
        <label>Change (+/−)<input name="change" type="number" required style="width:90px"></label><label>Reason<select name="reason"><option value="restock">Restock (purchase)</option><option value="adjustment">Adjustment (damage/count)</option></select></label><button class="btn">Apply</button></form>
        <h2 style="margin-top:16px">History</h2><table>${hist.slice(0, 30).map(h => `<tr><td class="mut">${new Date(h.created_at).toLocaleString()}</td><td>${esc(h.outlet_name)}</td><td>${h.reason}</td><td class="n">${h.change > 0 ? '+' : ''}${h.change}</td><td class="mut">${esc(h.user_name || '')}</td></tr>`).join('')}</table>`);
      $('#sf', m).onsubmit = guard(async (ev) => { ev.preventDefault(); const fd = formObj(ev.target);
        await api(`/products/${p.id}/stock`, { method: 'POST', body: { outlet_id: Number(fd.outlet_id), change: Number(fd.change), reason: fd.reason } });
        m.remove(); toast('Stock updated'); pages.products(); });
    }
  });
});

pages.transfers = guard(async () => {
  shell('Stock Transfer');
  const [list, products] = await Promise.all([api('/stock-transfers'), api('/products')]);
  const opts = (sel) => S.outlets.map(o => `<option value="${o.id}" ${o.id === sel ? 'selected' : ''}>${esc(o.name)}</option>`).join('');
  page(`<div class="card"><h2>New transfer</h2><form id="tf" class="row">
      <label>From<select name="from" ${hq() ? '' : 'disabled'}>${opts(S.user.outlet_id || S.outlets[0]?.id)}</select></label>
      <label>To<select name="to">${opts(S.outlets[1]?.id)}</select></label>
      <label>Product<select name="product">${products.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></label>
      <label>Qty<input name="qty" type="number" min="1" required style="width:80px"></label><label>Note<input name="note"></label><button class="btn">Transfer</button></form></div>
    <div class="card"><h2>Recent transfers</h2><table><tr><th>When</th><th>From</th><th>To</th><th>Items</th><th>By</th></tr>
    ${list.map(t => `<tr><td class="mut">${new Date(t.created_at).toLocaleString()}</td><td>${esc(t.from_outlet)}</td><td>${esc(t.to_outlet)}</td><td>${(t.items || []).map(i => `${esc(i.name)} × ${i.quantity}`).join(', ')}</td><td>${esc(t.user_name || '')}</td></tr>`).join('')}</table></div>`);
  $('#tf').onsubmit = guard(async (e) => { e.preventDefault(); const f = e.target;
    await api('/stock-transfers', { method: 'POST', body: { from_outlet_id: Number(f.from.value), to_outlet_id: Number(f.to.value), note: f.note.value || undefined, items: [{ product_id: Number(f.product.value), quantity: Number(f.qty.value) }] } });
    toast('Transferred'); pages.transfers(); });
});

pages.customers = guard(async () => {
  shell('Customers', '<button class="btn" id="addCu">+ Customer</button>');
  const draw = async (s = '') => {
    const list = await api('/customers' + q({ search: s }));
    $('#ct').innerHTML = `<tr><th>Name</th><th>Phone</th><th>Email</th><th></th></tr>` + list.map(c => `<tr><td>${esc(c.name)}</td><td>${esc(c.phone || '')}</td><td>${esc(c.email || '')}</td><td><button class="btn sec sm" data-v="${c.id}">View</button></td></tr>`).join('');
  };
  page(`<div class="card"><input id="cs" placeholder="Search name or phone" style="margin-bottom:10px"><table id="ct"></table></div>`);
  await draw();
  $('#cs').oninput = (e) => { clearTimeout(S.cst); S.cst = setTimeout(() => draw(e.target.value), 250); };
  $('#ct').onclick = guard(async (e) => { if (!e.target.dataset.v) return; const c = await api('/customers/' + e.target.dataset.v);
    modal(`<h2>${esc(c.name)}</h2><p>${esc(c.phone || '')} ${esc(c.email || '')}</p><p>Bills: <b>${c.orders}</b> · Total spent: <b>${rs(c.total_spent)}</b></p>`); });
  $('#addCu').onclick = () => { const m = modal(`<h2>New customer</h2><form id="cf" class="row" style="flex-direction:column;align-items:stretch"><label>Name<input name="name" required></label><label>Phone<input name="phone"></label><label>Email<input name="email" type="email"></label><button class="btn">Save</button></form>`);
    $('#cf', m).onsubmit = guard(async (e) => { e.preventDefault(); const f = formObj(e.target); await api('/customers', { method: 'POST', body: { name: f.name, phone: f.phone || null, email: f.email || null } }); m.remove(); toast('Saved'); draw(); }); };
});

pages.outlets = guard(async () => {
  shell('Outlets', '<button class="btn" id="addO">+ Outlet</button>');
  const list = await api('/outlets');
  page(`<div class="card"><table><tr><th>Code</th><th>Name</th><th>Address</th><th>Phone</th><th>GSTIN</th><th>Status</th><th></th></tr>
    ${list.map(o => `<tr><td><b>${esc(o.code)}</b></td><td>${esc(o.name)}</td><td>${esc(o.address || '')}</td><td>${esc(o.phone || '')}</td><td>${esc(o.gstin || '')}</td><td>${o.active ? '<span class="pill paid">open</span>' : '<span class="pill cancelled">closed</span>'}</td><td><button class="btn sec sm" data-e="${o.id}">Edit</button></td></tr>`).join('')}</table>
    <p class="mut">${list.length} outlets. Bill numbers use the code, e.g. ${esc(list[0]?.code || 'MDU')}-000123.</p></div>`);
  const form = (o = {}) => `<form id="of" class="row" style="flex-direction:column;align-items:stretch"><label>Name<input name="name" required value="${esc(o.name)}"></label><label>Code (short, for bill numbers)<input name="code" required maxlength="10" value="${esc(o.code)}"></label>
    <label>Address<input name="address" value="${esc(o.address)}"></label><label>Phone<input name="phone" value="${esc(o.phone)}"></label><label>GSTIN (if different)<input name="gstin" value="${esc(o.gstin)}"></label>
    ${o.id ? `<label style="flex-direction:row;gap:6px"><input type="checkbox" name="active" ${o.active ? 'checked' : ''}> Open</label>` : ''}<button class="btn">Save</button></form>`;
  const save = (id, m) => guard(async (e) => { e.preventDefault(); const f = formObj(e.target);
    const b = { name: f.name, code: f.code, address: f.address || null, phone: f.phone || null, gstin: f.gstin || null };
    if (id) b.active = !!f.active;
    await api(id ? `/outlets/${id}` : '/outlets', { method: id ? 'PATCH' : 'POST', body: b });
    m.remove(); toast('Saved'); await loadOutlets(); pages.outlets(); });
  $('#addO').onclick = () => { const m = modal('<h2>New outlet</h2>' + form()); $('#of', m).onsubmit = save(null, m); };
  $('#page').onclick = (e) => { const id = e.target.dataset.e; if (!id) return; const o = list.find(x => String(x.id) === id); const m = modal('<h2>Edit outlet</h2>' + form(o)); $('#of', m).onsubmit = save(id, m); };
});

pages.staff = guard(async () => {
  shell('Staff', isOwner() ? '<button class="btn" id="addU">+ Staff</button>' : '');
  const list = await api('/users');
  page(`<div class="card"><table><tr><th>Name</th><th>Email</th><th>Role</th><th>Outlet</th><th>Status</th><th></th></tr>
    ${list.map(u => `<tr><td>${esc(u.name)}</td><td>${esc(u.email)}</td><td>${u.role}</td><td>${esc(u.outlet_name || 'Head office')}</td><td>${u.active ? 'active' : '<span class="pill cancelled">disabled</span>'}</td>
    <td>${isOwner() && u.role !== 'owner' ? `<button class="btn sec sm" data-e="${u.id}">Edit</button>` : ''}</td></tr>`).join('')}</table>
    <p class="mut">Cashier = billing only, one outlet. Manager with outlet = runs that outlet. Manager without outlet = area/head-office manager.</p></div>`);
  const outletOpts = (sel) => `<option value="">Head office (all outlets)</option>` + S.outlets.map(o => `<option value="${o.id}" ${o.id === sel ? 'selected' : ''}>${esc(o.name)}</option>`).join('');
  const form = (u = {}) => `<form id="uf" class="row" style="flex-direction:column;align-items:stretch"><label>Name<input name="name" required value="${esc(u.name)}"></label>
    ${u.id ? '' : '<label>Email (login)<input name="email" type="email" required></label>'}<label>${u.id ? 'New password (leave empty to keep)' : 'Password (min 8)'}<input name="password" type="password" ${u.id ? '' : 'required minlength="8"'}></label>
    <label>Role<select name="role"><option value="cashier" ${u.role === 'cashier' ? 'selected' : ''}>Cashier</option><option value="manager" ${u.role === 'manager' ? 'selected' : ''}>Manager</option></select></label>
    <label>Outlet<select name="outlet_id">${outletOpts(u.outlet_id)}</select></label>${u.id ? `<label style="flex-direction:row;gap:6px"><input type="checkbox" name="active" ${u.active ? 'checked' : ''}> Active</label>` : ''}<button class="btn">Save</button></form>`;
  if ($('#addU')) $('#addU').onclick = () => { const m = modal('<h2>New staff</h2>' + form()); $('#uf', m).onsubmit = guard(async (e) => { e.preventDefault(); const f = formObj(e.target);
    await api('/users', { method: 'POST', body: { name: f.name, email: f.email, password: f.password, role: f.role, outlet_id: f.outlet_id ? Number(f.outlet_id) : null } }); m.remove(); toast('Staff added'); pages.staff(); }); };
  $('#page').onclick = (e) => { const id = e.target.dataset.e; if (!id) return; const u = list.find(x => String(x.id) === id);
    const m = modal('<h2>Edit staff</h2>' + form(u)); $('#uf', m).onsubmit = guard(async (ev) => { ev.preventDefault(); const f = formObj(ev.target);
      const b = { name: f.name, role: f.role, outlet_id: f.outlet_id ? Number(f.outlet_id) : null, active: !!f.active }; if (f.password) b.password = f.password;
      await api('/users/' + id, { method: 'PATCH', body: b }); m.remove(); toast('Saved'); pages.staff(); }); };
});

pages.apikeys = guard(async () => {
  shell('API Keys', '<button class="btn" id="addK">+ New key</button>');
  const list = await api('/api-keys');
  page(`<div class="card"><p class="mut">Use these in your websites / other projects as header <code>x-api-key</code>. Keep them on your server side only. A key can be locked to one outlet.</p>
    <table><tr><th>Name</th><th>Key starts with</th><th>Outlet</th><th>Last used</th><th>Status</th><th></th></tr>
    ${list.map(k => `<tr><td>${esc(k.name)}</td><td><code>${esc(k.prefix)}…</code></td><td>${esc(k.outlet_name || 'All')}</td><td class="mut">${k.last_used_at ? new Date(k.last_used_at).toLocaleString() : 'never'}</td>
    <td>${k.revoked_at ? '<span class="pill cancelled">revoked</span>' : '<span class="pill paid">active</span>'}</td><td>${k.revoked_at ? '' : `<button class="btn red sm" data-rv="${k.id}">Revoke</button>`}</td></tr>`).join('')}</table></div>`);
  $('#addK').onclick = () => { const m = modal(`<h2>New API key</h2><form id="kf" class="row" style="flex-direction:column;align-items:stretch"><label>Name<input name="name" required placeholder="e.g. Website - Chennai"></label>
    <label>Outlet<select name="outlet_id"><option value="">All outlets</option>${S.outlets.map(o => `<option value="${o.id}">${esc(o.name)}</option>`).join('')}</select></label><button class="btn">Create</button></form>`);
    $('#kf', m).onsubmit = guard(async (e) => { e.preventDefault(); const f = formObj(e.target);
      const k = await api('/api-keys', { method: 'POST', body: { name: f.name, outlet_id: f.outlet_id ? Number(f.outlet_id) : null } });
      m.remove(); modal(`<h2>Copy your key now</h2><p>It will <b>not</b> be shown again.</p><code class="key">${esc(k.key)}</code>`); pages.apikeys(); }); };
  $('#page').onclick = guard(async (e) => { const id = e.target.dataset.rv; if (id && confirm('Revoke this key? Apps using it will stop working.')) { await api('/api-keys/' + id, { method: 'DELETE' }); toast('Revoked'); pages.apikeys(); } });
});

pages.audit = guard(async () => {
  shell('Audit Log', `<input id="af" placeholder="filter: orders, users, stock…" value="${esc(S.af || '')}"> <button class="btn sec" id="ag">Filter</button>`);
  const list = await api('/audit-logs' + q({ action: S.af, limit: 300 }));
  page(`<div class="card"><table><tr><th>When</th><th>Who</th><th>Action</th><th>Details</th></tr>
    ${list.map(a => `<tr><td class="mut">${new Date(a.created_at).toLocaleString()}</td><td>${esc(a.user_name || (a.api_key_name ? 'API: ' + a.api_key_name : ''))}</td><td><code>${esc(a.action)}</code></td><td class="mut" style="max-width:420px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(JSON.stringify(a.body))}">${esc(a.body ? JSON.stringify(a.body) : '')}</td></tr>`).join('')}</table></div>`);
  $('#ag').onclick = () => { S.af = $('#af').value; pages.audit(); };
});

pages.settings = guard(async () => {
  shell('Settings');
  const s = await api('/store');
  page(`<div class="card"><form id="sf" class="row" style="flex-direction:column;align-items:stretch;max-width:480px">
    <label>Business name<input name="name" value="${esc(s.name)}"></label><label>GSTIN<input name="gstin" value="${esc(s.gstin)}"></label>
    <label>Timezone<input name="timezone" value="${esc(s.timezone)}"></label>
    <label>Receipt header line<input name="receipt_header" value="${esc(s.settings.receipt_header)}"></label>
    <label>Receipt footer line<input name="receipt_footer" value="${esc(s.settings.receipt_footer)}" placeholder="Thank you! Visit again"></label>
    <button class="btn">Save</button></form>
    <p class="mut">Store login code: <b>${esc(s.slug)}</b> (staff type this when logging in)</p></div>
    <div class="card"><h2>Install as desktop app</h2><p>In Chrome or Edge, click the install icon in the address bar (or menu → "Install POS Admin"). It opens in its own window with a desktop/Start-menu icon.</p></div>`);
  $('#sf').onsubmit = guard(async (e) => { e.preventDefault(); const f = formObj(e.target);
    await api('/store', { method: 'PATCH', body: { name: f.name, gstin: f.gstin || null, timezone: f.timezone, settings: { receipt_header: f.receipt_header, receipt_footer: f.receipt_footer } } });
    toast('Saved'); });
});

// ---------- login & boot ----------
function loginPage() {
  $('#app').innerHTML = `<div class="login"><div class="card"><h1 style="margin-top:0">POS Admin</h1>
    <form id="lf"><input name="store" placeholder="Store code (e.g. rag-cafe)" required value="${esc(localStorage.getItem('pos.store') || '')}">
    <input name="email" type="email" placeholder="Email" required><input name="password" type="password" placeholder="Password" required>
    <button class="btn" style="width:100%">Login</button></form></div></div>`;
  $('#lf').onsubmit = guard(async (e) => {
    e.preventDefault(); const f = formObj(e.target);
    const r = await api('/auth/login', { method: 'POST', body: f });
    localStorage.setItem('pos.token', r.token); localStorage.setItem('pos.store', f.store);
    S.token = r.token; render();
  });
}
async function loadOutlets() { S.outlets = await api('/outlets'); }

async function render() {
  if (!S.token) return loginPage();
  try {
    if (!S.user) { S.user = await api('/me'); await loadOutlets(); connectLive(); }
  } catch (e) { toast(e.message, true); return loginPage(); }
  const r = route();
  const m = MENU.find(x => x[0] === r && x[2]());
  (pages[m ? r : 'dashboard'])();
}
window.addEventListener('hashchange', () => { document.querySelectorAll('.modal').forEach(m => m.remove()); render(); });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
render();
