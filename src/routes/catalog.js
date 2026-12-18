// Categories, products, per-outlet stock & price, stock transfers
const express = require('express');
const { z } = require('zod');
const { parse } = require('../validate');
const { HttpError, notFound } = require('../errors');
const { allow, resolveOutlet, STAFF, MANAGERS } = require('../middleware/auth');
const { unique, setClause } = require('../util');
const { changeStock } = require('../stock');

const money = z.number().int().min(0); // paise
const productBase = z.object({
  name: z.string().min(1),
  category_id: z.number().int().nullable().optional(),
  sku: z.string().nullable().optional(),
  barcode: z.string().nullable().optional(),
  price: money,
  cost: money.optional(),
  tax_rate: z.number().min(0).max(100).optional(),
  track_stock: z.boolean().optional(),
  low_stock_alert: z.number().int().min(0).optional(),
  active: z.boolean().optional(),
});
const productCreate = productBase.extend({
  // opening stock per outlet: [{ outlet_id: 1, quantity: 50 }]
  stock: z.array(z.object({ outlet_id: z.number().int(), quantity: z.number().int().positive() })).optional(),
});
const productUpdate = productBase.partial();

const stockAdjust = z.object({
  outlet_id: z.number().int().optional(),
  change: z.number().int().refine(n => n !== 0, 'change cannot be 0'),
  reason: z.enum(['restock', 'adjustment']).default('adjustment'),
});
const outletPrice = z.object({ outlet_id: z.number().int().optional(), price_override: money.nullable() });
const transferSchema = z.object({
  from_outlet_id: z.number().int().optional(),
  to_outlet_id: z.number().int(),
  items: z.array(z.object({ product_id: z.number().int(), quantity: z.number().int().positive() })).min(1),
  note: z.string().optional(),
});

module.exports = (db) => {
  const r = express.Router();
  const READ = [...STAFF, 'integration'];

  const getProduct = async (id, storeId) => {
    const p = await db.one('SELECT * FROM products WHERE id = $1 AND store_id = $2', [id, storeId]);
    if (!p) throw notFound('Product');
    return p;
  };
  const checkCategory = async (catId, storeId) => {
    if (catId == null) return;
    if (!await db.one('SELECT 1 FROM categories WHERE id = $1 AND store_id = $2', [catId, storeId])) throw notFound('Category');
  };
  const productWithOutlets = async (id, req) => {
    const p = await getProduct(id, req.auth.storeId);
    p.outlets = await db.many(`SELECT o.id AS outlet_id, o.name AS outlet_name, COALESCE(op.stock,0) AS stock,
        op.price_override, COALESCE(op.price_override, $2) AS price
      FROM outlets o LEFT JOIN outlet_products op ON op.outlet_id = o.id AND op.product_id = $1
      WHERE o.store_id = $3 AND ($4::int IS NULL OR o.id = $4) ORDER BY o.id`, [p.id, p.price, req.auth.storeId, req.auth.outletId]);
    p.total_stock = p.outlets.reduce((s, o) => s + o.stock, 0);
    return p;
  };

  // ---- Categories ----
  r.get('/categories', allow(...READ), async (req, res) => {
    res.json(await db.many('SELECT * FROM categories WHERE store_id = $1 ORDER BY name', [req.auth.storeId]));
  });
  r.post('/categories', allow(...MANAGERS), async (req, res) => {
    const { name } = parse(z.object({ name: z.string().min(1) }), req.body);
    res.status(201).json(await unique(db.one('INSERT INTO categories (store_id, name) VALUES ($1,$2) RETURNING *', [req.auth.storeId, name]), 'Category already exists'));
  });
  r.delete('/categories/:id', allow(...MANAGERS), async (req, res) => {
    const x = await db.query('DELETE FROM categories WHERE id = $1 AND store_id = $2', [req.params.id, req.auth.storeId]);
    if (!x.rowCount) throw notFound('Category');
    res.status(204).end();
  });

  // ---- Products ----
  // GET /products?outlet_id=2&search=tea&category_id=1&low_stock=true&include_inactive=true
  // With an outlet: stock + price are for that outlet. Without (head office): total stock across outlets.
  r.get('/products', allow(...READ), async (req, res) => {
    const outletId = await resolveOutlet(db, req, req.query.outlet_id);
    const where = ['p.store_id = $1'];
    const vals = [req.auth.storeId, outletId];
    const add = (sql, v) => { vals.push(v); where.push(sql.replace('?', '$' + vals.length)); };
    if (req.query.search) {
      vals.push(`%${req.query.search}%`, req.query.search);
      where.push(`(p.name ILIKE $${vals.length - 1} OR p.sku = $${vals.length} OR p.barcode = $${vals.length})`);
    }
    if (req.query.category_id) add('p.category_id = ?', Number(req.query.category_id));
    if (req.query.include_inactive !== 'true' || req.auth.role === 'integration') where.push('p.active');
    let sql = `SELECT p.*, c.name AS category_name,
        COALESCE(op.price_override, p.price) AS price, p.price AS base_price,
        CASE WHEN $2::int IS NULL THEN (SELECT COALESCE(SUM(stock),0) FROM outlet_products x WHERE x.product_id = p.id)
             ELSE COALESCE(op.stock, 0) END AS stock
      FROM products p LEFT JOIN categories c ON c.id = p.category_id
      LEFT JOIN outlet_products op ON op.product_id = p.id AND op.outlet_id = $2
      WHERE ${where.join(' AND ')}`;
    if (req.query.low_stock === 'true') sql = `SELECT * FROM (${sql}) t WHERE track_stock AND stock <= low_stock_alert`;
    res.json(await db.many(sql + ' ORDER BY name', vals));
  });

  r.get('/products/barcode/:code', allow(...READ), async (req, res) => {
    const p = await db.one('SELECT id FROM products WHERE store_id = $1 AND barcode = $2 AND active', [req.auth.storeId, req.params.code]);
    if (!p) throw notFound('Product');
    res.json(await productWithOutlets(p.id, req));
  });

  r.get('/products/:id', allow(...READ), async (req, res) => res.json(await productWithOutlets(req.params.id, req)));

  r.post('/products', allow(...MANAGERS), async (req, res) => {
    const b = parse(productCreate, req.body);
    await checkCategory(b.category_id, req.auth.storeId);
    for (const s of b.stock || []) await resolveOutlet(db, req, s.outlet_id);
    const id = await unique(db.tx(async (t) => {
      const p = await t.one(`INSERT INTO products (store_id, category_id, name, sku, barcode, price, cost, tax_rate, track_stock, low_stock_alert, active)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`, [req.auth.storeId, b.category_id ?? null, b.name, b.sku ?? null,
        b.barcode ?? null, b.price, b.cost ?? 0, b.tax_rate ?? 0, b.track_stock ?? true, b.low_stock_alert ?? 5, b.active ?? true]);
      for (const s of b.stock || []) {
        await changeStock(t, { storeId: req.auth.storeId, outletId: s.outlet_id, productId: p.id, change: s.quantity, reason: 'restock', userId: req.auth.user.id });
      }
      return p.id;
    }), 'SKU or barcode already used');
    res.status(201).json(await productWithOutlets(id, req));
  });

  r.patch('/products/:id', allow(...MANAGERS), async (req, res) => {
    const p = await getProduct(req.params.id, req.auth.storeId);
    const b = parse(productUpdate, req.body);
    if ('category_id' in b) await checkCategory(b.category_id, req.auth.storeId);
    if (Object.keys(b).length) {
      const [set, vals] = setClause(b, 2);
      await unique(db.query(`UPDATE products SET ${set}, updated_at = now() WHERE id = $1`, [p.id, ...vals]), 'SKU or barcode already used');
    }
    res.json(await productWithOutlets(p.id, req));
  });

  r.delete('/products/:id', allow(...MANAGERS), async (req, res) => {
    const p = await getProduct(req.params.id, req.auth.storeId);
    await db.query('UPDATE products SET active = false, updated_at = now() WHERE id = $1', [p.id]);
    res.status(204).end();
  });

  // Add / remove stock in one outlet
  r.post('/products/:id/stock', allow(...MANAGERS), async (req, res) => {
    const p = await getProduct(req.params.id, req.auth.storeId);
    const b = parse(stockAdjust, req.body);
    const outletId = await resolveOutlet(db, req, b.outlet_id, { required: true });
    await db.tx(t => changeStock(t, { storeId: req.auth.storeId, outletId, productId: p.id, change: b.change, reason: b.reason, userId: req.auth.user.id, name: p.name }));
    res.json(await productWithOutlets(p.id, req));
  });

  // Different price in one outlet (e.g. airport branch). null = use normal price.
  r.put('/products/:id/outlet-price', allow('owner'), async (req, res) => {
    const p = await getProduct(req.params.id, req.auth.storeId);
    const b = parse(outletPrice, req.body);
    const outletId = await resolveOutlet(db, req, b.outlet_id, { required: true });
    await db.query(`INSERT INTO outlet_products (outlet_id, product_id, price_override) VALUES ($1,$2,$3)
      ON CONFLICT (outlet_id, product_id) DO UPDATE SET price_override = EXCLUDED.price_override`, [outletId, p.id, b.price_override]);
    res.json(await productWithOutlets(p.id, req));
  });

  r.get('/products/:id/stock-history', allow(...MANAGERS), async (req, res) => {
    const p = await getProduct(req.params.id, req.auth.storeId);
    const outletId = await resolveOutlet(db, req, req.query.outlet_id);
    res.json(await db.many(`SELECT m.*, o.name AS outlet_name, u.name AS user_name FROM stock_movements m
      JOIN outlets o ON o.id = m.outlet_id LEFT JOIN users u ON u.id = m.user_id
      WHERE m.product_id = $1 AND ($2::int IS NULL OR m.outlet_id = $2) ORDER BY m.id DESC LIMIT 200`, [p.id, outletId]));
  });

  // ---- Stock transfer between outlets ----
  r.post('/stock-transfers', allow(...MANAGERS), async (req, res) => {
    const b = parse(transferSchema, req.body);
    const from = await resolveOutlet(db, req, b.from_outlet_id, { required: true });
    const to = Number(b.to_outlet_id);
    if (!await db.one('SELECT 1 FROM outlets WHERE id = $1 AND store_id = $2', [to, req.auth.storeId])) throw notFound('Destination outlet');
    if (from === to) throw new HttpError(400, 'From and to outlet must be different');
    const id = await db.tx(async (t) => {
      const tr = await t.one(`INSERT INTO stock_transfers (store_id, from_outlet_id, to_outlet_id, user_id, note) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [req.auth.storeId, from, to, req.auth.user.id, b.note ?? null]);
      for (const it of b.items) {
        const p = await t.one('SELECT id, name FROM products WHERE id = $1 AND store_id = $2', [it.product_id, req.auth.storeId]);
        if (!p) throw notFound(`Product ${it.product_id}`);
        const common = { storeId: req.auth.storeId, productId: p.id, transferId: tr.id, userId: req.auth.user.id, name: p.name };
        await changeStock(t, { ...common, outletId: from, change: -it.quantity, reason: 'transfer_out' });
        await changeStock(t, { ...common, outletId: to, change: it.quantity, reason: 'transfer_in' });
        await t.query('INSERT INTO stock_transfer_items (transfer_id, product_id, quantity) VALUES ($1,$2,$3)', [tr.id, p.id, it.quantity]);
      }
      return tr.id;
    });
    res.status(201).json(await db.one(`SELECT t.*, (SELECT json_agg(json_build_object('product_id', i.product_id, 'name', p.name, 'quantity', i.quantity))
      FROM stock_transfer_items i JOIN products p ON p.id = i.product_id WHERE i.transfer_id = t.id) AS items FROM stock_transfers t WHERE t.id = $1`, [id]));
  });

  r.get('/stock-transfers', allow(...MANAGERS), async (req, res) => {
    const own = req.auth.outletId;
    res.json(await db.many(`SELECT t.*, f.name AS from_outlet, d.name AS to_outlet, u.name AS user_name,
        (SELECT json_agg(json_build_object('product_id', i.product_id, 'name', p.name, 'quantity', i.quantity))
         FROM stock_transfer_items i JOIN products p ON p.id = i.product_id WHERE i.transfer_id = t.id) AS items
      FROM stock_transfers t JOIN outlets f ON f.id = t.from_outlet_id JOIN outlets d ON d.id = t.to_outlet_id
      LEFT JOIN users u ON u.id = t.user_id
      WHERE t.store_id = $1 AND ($2::int IS NULL OR t.from_outlet_id = $2 OR t.to_outlet_id = $2)
      ORDER BY t.id DESC LIMIT 100`, [req.auth.storeId, own]));
  });

  return r;
};
