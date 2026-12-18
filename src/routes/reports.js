// Reports. Dates use the store's timezone (default Asia/Kolkata), so "today" means today in India.
// ?from=YYYY-MM-DD&to=YYYY-MM-DD&outlet_id=  (no outlet_id = all outlets, for head office)
const express = require('express');
const { allow, resolveOutlet, MANAGERS } = require('../middleware/auth');

module.exports = (db) => {
  const r = express.Router();

  async function ctx(req) {
    const s = await db.one('SELECT timezone FROM stores WHERE id = $1', [req.auth.storeId]);
    const today = new Date().toLocaleDateString('en-CA', { timeZone: s.timezone }); // YYYY-MM-DD
    const from = req.query.from || today;
    const to = req.query.to || req.query.from || today;
    const outletId = await resolveOutlet(db, req, req.query.outlet_id);
    // $1 store, $2 outlet|null, $3 tz, $4 from, $5 to
    return { vals: [req.auth.storeId, outletId, s.timezone, from, to], from, to, outletId };
  }
  const F = `o.store_id = $1 AND ($2::int IS NULL OR o.outlet_id = $2)
    AND (o.created_at AT TIME ZONE $3)::date BETWEEN $4::date AND $5::date`;

  r.get('/reports/summary', allow(...MANAGERS), async (req, res) => {
    const c = await ctx(req);
    const sales = await db.one(`SELECT COUNT(*) AS orders, COALESCE(SUM(subtotal),0) AS subtotal, COALESCE(SUM(tax),0) AS tax,
      COALESCE(SUM(discount),0) AS discount, COALESCE(SUM(total),0) AS revenue, COALESCE(ROUND(AVG(total)),0) AS avg_bill
      FROM orders o WHERE ${F} AND status = 'paid'`, c.vals);
    const refunds = await db.one(`SELECT COUNT(*) AS count, COALESCE(SUM(total),0) AS amount FROM orders o WHERE ${F} AND status = 'refunded'`, c.vals);
    const byMethod = await db.many(`SELECT p.method, SUM(p.amount) AS amount
      FROM payments p JOIN orders o ON o.id = p.order_id WHERE ${F} AND o.status = 'paid' GROUP BY p.method ORDER BY amount DESC`, c.vals);
    // Cash "tendered" includes the change we gave back. Real cash kept = cash - change.
    const change = await db.one(`SELECT COALESCE(SUM(change_due),0) AS c FROM orders o WHERE ${F} AND status = 'paid'`, c.vals);
    const cash = byMethod.find(m => m.method === 'cash');
    if (cash) cash.amount -= change.c;
    const profit = await db.one(`SELECT COALESCE(SUM(i.line_total - i.cost * i.quantity),0) AS gross_profit
      FROM order_items i JOIN orders o ON o.id = i.order_id WHERE ${F} AND o.status = 'paid'`, c.vals);
    res.json({ from: c.from, to: c.to, outlet_id: c.outletId, ...sales, gross_profit: profit.gross_profit, refunds, payments_by_method: byMethod });
  });

  // Compare all outlets side by side (head office view)
  r.get('/reports/outlets', allow(...MANAGERS), async (req, res) => {
    const c = await ctx(req);
    res.json(await db.many(`SELECT ot.id AS outlet_id, ot.name, ot.code,
        COUNT(o.id) AS orders, COALESCE(SUM(o.total),0) AS revenue, COALESCE(ROUND(AVG(o.total)),0) AS avg_bill
      FROM outlets ot LEFT JOIN orders o ON o.outlet_id = ot.id AND o.status = 'paid'
        AND (o.created_at AT TIME ZONE $3)::date BETWEEN $4::date AND $5::date
      WHERE ot.store_id = $1 AND ($2::int IS NULL OR ot.id = $2)
      GROUP BY ot.id ORDER BY revenue DESC`, c.vals));
  });

  r.get('/reports/top-products', allow(...MANAGERS), async (req, res) => {
    const c = await ctx(req);
    res.json(await db.many(`SELECT i.product_id, i.name, SUM(i.quantity) AS qty, SUM(i.line_total) AS sales
      FROM order_items i JOIN orders o ON o.id = i.order_id WHERE ${F} AND o.status = 'paid'
      GROUP BY i.product_id, i.name ORDER BY qty DESC LIMIT $6`, [...c.vals, Math.min(Number(req.query.limit) || 10, 100)]));
  });

  r.get('/reports/daily', allow(...MANAGERS), async (req, res) => {
    const c = await ctx(req);
    res.json(await db.many(`SELECT to_char((o.created_at AT TIME ZONE $3)::date, 'YYYY-MM-DD') AS day, COUNT(*) AS orders, SUM(total) AS revenue
      FROM orders o WHERE ${F} AND status = 'paid' GROUP BY 1 ORDER BY 1`, c.vals));
  });

  r.get('/reports/low-stock', allow(...MANAGERS), async (req, res) => {
    const outletId = await resolveOutlet(db, req, req.query.outlet_id);
    res.json(await db.many(`SELECT p.id, p.name, p.sku, ot.id AS outlet_id, ot.name AS outlet_name, COALESCE(op.stock,0) AS stock, p.low_stock_alert
      FROM products p CROSS JOIN outlets ot LEFT JOIN outlet_products op ON op.product_id = p.id AND op.outlet_id = ot.id
      WHERE p.store_id = $1 AND ot.store_id = $1 AND ot.active AND p.active AND p.track_stock
        AND ($2::int IS NULL OR ot.id = $2) AND COALESCE(op.stock,0) <= p.low_stock_alert
      ORDER BY stock, ot.id`, [req.auth.storeId, outletId]));
  });

  return r;
};
