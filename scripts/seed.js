// Demo data: 1 business, 3 outlets, staff, products with stock, and a few bills.
// Login in the app: store "demo-cafe", owner@demo.com / demo12345 (also mdu.cashier@demo.com)
require('dotenv').config();
const bcrypt = require('bcryptjs');
const { createDb } = require('../src/db');
const { createApiKey } = require('../src/apikeys');
const { changeStock } = require('../src/stock');

(async () => {
  const db = createDb();
  await db.migrate();
  if (await db.one(`SELECT 1 FROM stores WHERE slug = 'demo-cafe'`)) { console.log('demo-cafe already exists'); return db.close(); }
  const key = await db.tx(async (t) => {
    const s = await t.one(`INSERT INTO stores (name, slug, gstin) VALUES ('Demo Cafe', 'demo-cafe', '33AAAAA0000A1Z5') RETURNING id`);
    const outlets = [];
    for (const [name, code, address] of [['Madurai', 'MDU', 'Anna Nagar, Madurai'], ['Chennai', 'CHE', 'T Nagar, Chennai'], ['Coimbatore', 'CBE', 'RS Puram, Coimbatore']]) {
      outlets.push((await t.one('INSERT INTO outlets (store_id, name, code, address) VALUES ($1,$2,$3,$4) RETURNING id', [s.id, name, code, address])).id);
    }
    const pw = bcrypt.hashSync('demo12345', 10);
    const owner = (await t.one(`INSERT INTO users (store_id, name, email, password_hash, role) VALUES ($1,'Demo Owner','owner@demo.com',$2,'owner') RETURNING id`, [s.id, pw])).id;
    await t.query(`INSERT INTO users (store_id, outlet_id, name, email, password_hash, role) VALUES ($1,$2,'Madurai Cashier','mdu.cashier@demo.com',$3,'cashier')`, [s.id, outlets[0], pw]);
    await t.query(`INSERT INTO users (store_id, outlet_id, name, email, password_hash, role) VALUES ($1,$2,'Chennai Manager','che.manager@demo.com',$3,'manager')`, [s.id, outlets[1], pw]);
    const cat = async (n) => (await t.one('INSERT INTO categories (store_id, name) VALUES ($1,$2) RETURNING id', [s.id, n])).id;
    const drinks = await cat('Drinks'), snacks = await cat('Snacks');
    const items = [[drinks, 'Filter Coffee', 'COF-01', 2500, 900], [drinks, 'Masala Tea', 'TEA-01', 2000, 700], [drinks, 'Badam Milk', 'MLK-01', 4000, 1800],
      [snacks, 'Samosa', 'SNK-01', 1500, 600], [snacks, 'Veg Puff', 'SNK-02', 2000, 900], [snacks, 'Plum Cake', 'SNK-03', 12000, 6000]];
    const pids = [];
    for (const [c, n, sku, price, cost] of items) {
      const p = await t.one(`INSERT INTO products (store_id, category_id, name, sku, price, cost, tax_rate) VALUES ($1,$2,$3,$4,$5,$6,5) RETURNING id`, [s.id, c, n, sku, price, cost]);
      pids.push({ id: p.id, price, cost, name: n });
      for (const o of outlets) await changeStock(t, { storeId: s.id, outletId: o, productId: p.id, change: n === 'Plum Cake' ? 3 : 40 + Math.floor(Math.random() * 40), reason: 'restock', userId: owner });
    }
    // some past bills over the last 10 days
    for (let i = 0; i < 60; i++) {
      const outlet = outlets[i % 3];
      const p = pids[Math.floor(Math.random() * 5)];
      const qty = 1 + Math.floor(Math.random() * 3);
      const lt = p.price * qty, tax = Math.round(lt * 0.05);
      const inv = await t.one(`UPDATE outlets SET next_invoice_no = next_invoice_no + 1 WHERE id = $1 RETURNING code, next_invoice_no - 1 AS no`, [outlet]);
      const when = new Date(Date.now() - Math.floor(Math.random() * 10) * 86400000 - Math.floor(Math.random() * 8) * 3600000);
      const o = await t.one(`INSERT INTO orders (store_id, outlet_id, invoice_no, user_id, status, subtotal, tax, total, paid, created_at)
        VALUES ($1,$2,$3,$4,'paid',$5,$6,$7,$7,$8) RETURNING id`, [s.id, outlet, `${inv.code}-${String(inv.no).padStart(6, '0')}`, owner, lt, tax, lt + tax, when]);
      await t.query(`INSERT INTO order_items (order_id, product_id, name, unit_price, cost, quantity, tax_rate, tax, line_total) VALUES ($1,$2,$3,$4,$5,$6,5,$7,$8)`, [o.id, p.id, p.name, p.price, p.cost, qty, tax, lt]);
      await t.query(`INSERT INTO payments (order_id, method, amount, created_at) VALUES ($1,$2,$3,$4)`, [o.id, ['cash', 'upi', 'card'][i % 3], lt + tax, when]);
    }
    return createApiKey(t, { storeId: s.id, name: 'Demo website', userId: owner });
  });
  console.log('Seeded demo-cafe (3 outlets). API key:', key.key);
  await db.close();
})().catch((e) => { console.error(e); process.exit(1); });
