// Run: TEST_DATABASE_URL=postgres://pos:pos@localhost:5432/pos_test npm test
// WARNING: the test database is wiped on every run. Never point it at real data.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('http');
const os = require('os');
const path = require('path');
const fs = require('fs');
const request = require('supertest');
const WebSocket = require('ws');
process.env.NODE_ENV = 'test';
process.env.UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-up-'));
const { createDb } = require('../src/db');
const { createApp } = require('../src/app');
const { attachRealtime } = require('../src/realtime');

const url = process.env.TEST_DATABASE_URL || 'postgres://pos:pos@localhost:5432/pos_test';
let db, app, server, rt, base;
let owner, apiKey, mdu, che, cashierMdu, cashierChe, tea, cake;
const as = (t) => ({ Authorization: `Bearer ${t}` });

before(async () => {
  db = createDb(url);
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await db.migrate();
  app = createApp(db);
  server = http.createServer(app);
  rt = attachRealtime(server, db);
  await new Promise(r => server.listen(0, r));
  base = `127.0.0.1:${server.address().port}`;

  const reg = await request(app).post('/api/auth/register').send({
    store: { name: 'Rag Cafe', slug: 'rag-cafe', gstin: '33ABCDE1234F1Z5' },
    owner: { name: 'Pandian', email: 'owner@example.com', password: 'secret123' },
    outlet: { name: 'Madurai', code: 'mdu' },
  }).expect(201);
  owner = reg.body.token;
  apiKey = reg.body.api_key;
  mdu = reg.body.user && (await request(app).get('/api/outlets').set(as(owner))).body[0];
});

after(async () => { rt.close(); server.close(); await db.close(); });

test('outlets: owner adds a second outlet; codes are unique', async () => {
  che = (await request(app).post('/api/outlets').set(as(owner)).send({ name: 'Chennai', code: 'che', address: 'T Nagar' }).expect(201)).body;
  assert.equal(che.code, 'CHE');
  await request(app).post('/api/outlets').set(as(owner)).send({ name: 'X', code: 'CHE' }).expect(409);
});

test('staff: cashier must belong to an outlet', async () => {
  await request(app).post('/api/users').set(as(owner)).send({ name: 'A', email: 'a@x.com', password: 'cashier123', role: 'cashier' }).expect(400);
  for (const [email, o] of [['kumar@x.com', mdu], ['ravi@x.com', che]]) {
    await request(app).post('/api/users').set(as(owner)).send({ name: email, email, password: 'cashier123', role: 'cashier', outlet_id: o.id }).expect(201);
  }
  cashierMdu = (await request(app).post('/api/auth/login').send({ store: 'rag-cafe', email: 'kumar@x.com', password: 'cashier123' })).body.token;
  cashierChe = (await request(app).post('/api/auth/login').send({ store: 'rag-cafe', email: 'ravi@x.com', password: 'cashier123' })).body.token;
  await request(app).post('/api/auth/login').send({ store: 'rag-cafe', email: 'kumar@x.com', password: 'bad' }).expect(401);
});

test('products: stock is separate per outlet', async () => {
  const cat = (await request(app).post('/api/categories').set(as(owner)).send({ name: 'Drinks' }).expect(201)).body;
  tea = (await request(app).post('/api/products').set(as(owner)).send({
    name: 'Masala Tea', category_id: cat.id, price: 2000, cost: 800, tax_rate: 5, barcode: '890001',
    stock: [{ outlet_id: mdu.id, quantity: 50 }, { outlet_id: che.id, quantity: 10 }],
  }).expect(201)).body;
  assert.equal(tea.total_stock, 60);
  cake = (await request(app).post('/api/products').set(as(owner)).send({
    name: 'Plum Cake', price: 12000, tax_rate: 18, low_stock_alert: 3, stock: [{ outlet_id: mdu.id, quantity: 2 }],
  }).expect(201)).body;
  const cheList = (await request(app).get('/api/products').set(as(cashierChe)).expect(200)).body;
  assert.equal(cheList.find(p => p.id === tea.id).stock, 10);
  const hq = (await request(app).get('/api/products').set(as(owner)).expect(200)).body;
  assert.equal(hq.find(p => p.id === tea.id).stock, 60);
  await request(app).post('/api/products').set(as(cashierMdu)).send({ name: 'X', price: 1 }).expect(403);
});

test('billing in Madurai reduces only Madurai stock; bill no. uses outlet code', async () => {
  const o = (await request(app).post('/api/orders').set(as(cashierMdu)).send({
    items: [{ product_id: tea.id, quantity: 2 }, { product_id: cake.id, quantity: 1 }],
    payments: [{ method: 'cash', amount: 20000 }],
  }).expect(201)).body;
  assert.equal(o.total, 18360);
  assert.equal(o.change_due, 1640);
  assert.equal(o.invoice_no, 'MDU-000001');
  const p = (await request(app).get(`/api/products/${tea.id}`).set(as(owner))).body;
  assert.deepEqual(p.outlets.map(x => x.stock), [48, 10]);
  const receipt = await request(app).get(`/api/orders/${o.id}/receipt`).set(as(cashierMdu)).expect(200);
  assert.match(receipt.text, /TOTAL INR\s+183\.60/);
  // Chennai cashier cannot see Madurai bill
  await request(app).get(`/api/orders/${o.id}`).set(as(cashierChe)).expect(404);
  await request(app).post('/api/orders').set(as(cashierChe)).send({ outlet_id: mdu.id, items: [{ product_id: tea.id, quantity: 1 }] }).expect(403);
});

test('head office must choose outlet when billing', async () => {
  await request(app).post('/api/orders').set(as(owner)).send({ items: [{ product_id: tea.id, quantity: 1 }] }).expect(400);
});

test('no overselling even when 5 bills hit at the same time', async () => {
  // cake: 1 left in Madurai
  await request(app).post(`/api/products/${cake.id}/stock`).set(as(owner)).send({ outlet_id: mdu.id, change: 1, reason: 'restock' }).expect(200);
  const results = await Promise.all(Array.from({ length: 5 }, () =>
    request(app).post('/api/orders').set(as(cashierMdu)).send({ items: [{ product_id: cake.id, quantity: 1 }] })));
  assert.equal(results.filter(r => r.status === 201).length, 2);
  assert.equal(results.filter(r => r.status === 409).length, 3);
  const p = (await request(app).get(`/api/products/${cake.id}`).set(as(owner))).body;
  assert.equal(p.outlets[0].stock, 0);
});

test('stock transfer Madurai -> Chennai', async () => {
  const t = (await request(app).post('/api/stock-transfers').set(as(owner))
    .send({ from_outlet_id: mdu.id, to_outlet_id: che.id, items: [{ product_id: tea.id, quantity: 8 }] }).expect(201)).body;
  assert.equal(t.items[0].quantity, 8);
  const p = (await request(app).get(`/api/products/${tea.id}`).set(as(owner))).body;
  assert.deepEqual(p.outlets.map(x => x.stock), [40, 18]);
  await request(app).post('/api/stock-transfers').set(as(owner))
    .send({ from_outlet_id: che.id, to_outlet_id: mdu.id, items: [{ product_id: tea.id, quantity: 999 }] }).expect(409);
});

test('outlet price override is used in that outlet only', async () => {
  await request(app).put(`/api/products/${tea.id}/outlet-price`).set(as(owner)).send({ outlet_id: che.id, price_override: 2500 }).expect(200);
  const o = (await request(app).post('/api/orders').set(as(cashierChe)).send({ items: [{ product_id: tea.id, quantity: 1 }] }).expect(201)).body;
  assert.equal(o.subtotal, 2500);
  assert.equal(o.invoice_no, 'CHE-000001');
  assert.equal(o.status, 'pending');
  await request(app).post(`/api/orders/${o.id}/cancel`).set(as(cashierChe)).expect(200);
});

test('API keys: default key works, outlet-locked key, revoke', async () => {
  const menu = await request(app).get('/api/products').set('x-api-key', apiKey).query({ outlet_id: che.id }).expect(200);
  assert.equal(menu.body.find(p => p.id === tea.id).price, 2500);
  await request(app).get('/api/reports/summary').set('x-api-key', apiKey).expect(403);

  const k = (await request(app).post('/api/api-keys').set(as(owner)).send({ name: 'Chennai website', outlet_id: che.id }).expect(201)).body;
  assert.ok(k.key.startsWith('pos_live_'));
  const o = (await request(app).post('/api/orders').set('x-api-key', k.key).send({ items: [{ product_id: tea.id, quantity: 1 }] }).expect(201)).body;
  assert.equal(o.outlet_id, che.id);
  assert.equal(o.source, 'api');
  await request(app).post(`/api/orders/${o.id}/payments`).set('x-api-key', k.key).send({ method: 'upi', amount: o.total, reference: 'UPI1' }).expect(200);
  await request(app).post('/api/orders').set('x-api-key', k.key).send({ outlet_id: mdu.id, items: [{ product_id: tea.id, quantity: 1 }] }).expect(403);

  const list = (await request(app).get('/api/api-keys').set(as(owner)).expect(200)).body;
  assert.ok(list.every(x => !('key_hash' in x) && !('key' in x)));
  await request(app).delete(`/api/api-keys/${k.id}`).set(as(owner)).expect(204);
  await request(app).get('/api/products').set('x-api-key', k.key).expect(401);
});

test('realtime: head office sees events from all outlets, outlet staff only their own', async () => {
  const connect = (token) => new Promise((res, rej) => {
    const ws = new WebSocket(`ws://${base}/realtime?token=${token}`);
    const msgs = [];
    ws.on('message', m => msgs.push(JSON.parse(m)));
    ws.on('open', () => res({ ws, msgs }));
    ws.on('error', rej);
  });
  const hq = await connect(owner);
  const cheWs = await connect(cashierChe);
  await new Promise(r => setTimeout(r, 100));
  await request(app).post('/api/orders').set(as(cashierMdu)).send({ items: [{ product_id: tea.id, quantity: 1 }], payments: [{ method: 'card', amount: 2100 }] }).expect(201);
  await new Promise(r => setTimeout(r, 200));
  assert.ok(hq.msgs.some(m => m.type === 'order.created' && m.outlet_id === mdu.id));
  assert.ok(hq.msgs.some(m => m.type === 'stock.changed'));
  assert.ok(!cheWs.msgs.some(m => m.type === 'order.created'));
  hq.ws.close(); cheWs.ws.close();
  await assert.rejects(new Promise((res, rej) => { const w = new WebSocket(`ws://${base}/realtime?token=bad`); w.on('open', res); w.on('error', rej); }));
});

test('refund needs manager and returns stock to the same outlet', async () => {
  const o = (await request(app).post('/api/orders').set(as(cashierMdu))
    .send({ items: [{ product_id: tea.id, quantity: 3 }], payments: [{ method: 'card', amount: 6300 }] }).expect(201)).body;
  await request(app).post(`/api/orders/${o.id}/refund`).set(as(cashierMdu)).expect(403);
  const before = (await request(app).get(`/api/products/${tea.id}`).set(as(owner))).body.outlets[0].stock;
  await request(app).post(`/api/orders/${o.id}/refund`).set(as(owner)).expect(200);
  await request(app).post(`/api/orders/${o.id}/refund`).set(as(owner)).expect(400);
  const afterStock = (await request(app).get(`/api/products/${tea.id}`).set(as(owner))).body.outlets[0].stock;
  assert.equal(afterStock, before + 3);
});

test('reports: per-outlet comparison, summary, low stock', async () => {
  const outlets = (await request(app).get('/api/reports/outlets').set(as(owner)).expect(200)).body;
  assert.equal(outlets.length, 2);
  assert.ok(outlets.find(o => o.code === 'MDU').revenue > 0);
  const s = (await request(app).get('/api/reports/summary').set(as(owner)).query({ outlet_id: mdu.id }).expect(200)).body;
  assert.equal(s.refunds.count, 1);
  assert.ok(s.gross_profit > 0);
  const low = (await request(app).get('/api/reports/low-stock').set(as(owner)).expect(200)).body;
  assert.ok(low.some(x => x.name === 'Plum Cake' && x.outlet_id === mdu.id));
  await request(app).get('/api/reports/summary').set(as(cashierMdu)).expect(403);
});

test('audit log records who did what, hides passwords', async () => {
  const logs = (await request(app).get('/api/audit-logs').set(as(owner)).query({ action: 'users' }).expect(200)).body;
  assert.ok(logs.length >= 2);
  assert.equal(logs[0].body.password, '[hidden]');
  assert.equal(logs[0].user_name, 'Pandian');
  await request(app).get('/api/audit-logs').set(as(cashierMdu)).expect(403);
});

test('image upload: type and size checks, served publicly', async () => {
  const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
  const r = (await request(app).post(`/api/products/${tea.id}/image`).set(as(owner)).attach('image', png, { filename: 'tea.png', contentType: 'image/png' }).expect(201)).body;
  assert.match(r.image_url, /^\/files\/\d+\/products\/.+\.png$/);
  await request(app).get(r.image_url).expect(200);
  await request(app).post(`/api/products/${tea.id}/image`).set(as(owner)).attach('image', Buffer.from('hi'), { filename: 'a.txt', contentType: 'text/plain' }).expect(400);
});

test('store settings: receipt footer', async () => {
  await request(app).patch('/api/store').set(as(owner)).send({ settings: { receipt_footer: 'Nandri! Meendum varuga' } }).expect(200);
  const o = (await request(app).get('/api/orders').set(as(owner)).query({ status: 'paid' })).body[0];
  const t = (await request(app).get(`/api/orders/${o.id}/receipt`).set(as(owner))).text;
  assert.match(t, /Nandri! Meendum varuga/);
});

test('stores are isolated + validation errors', async () => {
  const other = (await request(app).post('/api/auth/register').send({
    store: { name: 'Trenzo', slug: 'trenzo' }, owner: { name: 'P', email: 'p@x.com', password: 'secret123' },
  }).expect(201)).body.token;
  assert.equal((await request(app).get('/api/products').set(as(other))).body.length, 0);
  await request(app).get(`/api/products/${tea.id}`).set(as(other)).expect(404);
  await request(app).get('/api/products/abc').set(as(owner)).expect(400);
  const v = await request(app).post('/api/products').set(as(owner)).send({ name: '', price: -5 }).expect(400);
  assert.ok(v.body.details.length >= 2);
});
