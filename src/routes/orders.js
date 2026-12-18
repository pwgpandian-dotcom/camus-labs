// Orders (bills). Every bill belongs to one outlet.
// Price math (paise): line_total = price * qty (tax-exclusive); tax = round(line_total * rate / 100)
//                     total = subtotal + tax - discount
const express = require('express');
const { z } = require('zod');
const { parse } = require('../validate');
const { HttpError, notFound } = require('../errors');
const { allow, resolveOutlet, STAFF, MANAGERS } = require('../middleware/auth');
const { changeStock } = require('../stock');
const { publish } = require('../events');

const paymentSchema = z.object({
  method: z.enum(['cash', 'card', 'upi', 'wallet', 'other']),
  amount: z.number().int().positive(),
  reference: z.string().optional(),
});
const orderCreate = z.object({
  outlet_id: z.number().int().optional(),   // needed for head-office users and API keys
  items: z.array(z.object({ product_id: z.number().int(), quantity: z.number().int().positive() })).min(1),
  customer_id: z.number().int().optional(),
  discount: z.number().int().min(0).default(0),
  payments: z.array(paymentSchema).default([]),
  note: z.string().optional(),
});

module.exports = (db) => {
  const r = express.Router();

  const loadOrder = async (id, req, runner = db) => {
    const o = await runner.one(`SELECT o.*, ot.name AS outlet_name, ot.code AS outlet_code FROM orders o
      JOIN outlets ot ON ot.id = o.outlet_id WHERE o.id = $1 AND o.store_id = $2`, [id, req.auth.storeId]);
    if (!o || (req.auth.outletId && o.outlet_id !== req.auth.outletId)) throw notFound('Order');
    o.items = await runner.many('SELECT * FROM order_items WHERE order_id = $1 ORDER BY id', [o.id]);
    o.payments = await runner.many('SELECT * FROM payments WHERE order_id = $1 ORDER BY id', [o.id]);
    o.customer = o.customer_id ? await runner.one('SELECT id, name, phone FROM customers WHERE id = $1', [o.customer_id]) : null;
    return o;
  };

  const putStockBack = async (t, o, userId) => {
    for (const it of o.items) {
      if (!it.product_id) continue;
      const p = await t.one('SELECT track_stock FROM products WHERE id = $1', [it.product_id]);
      if (!p || !p.track_stock) continue;
      await changeStock(t, { storeId: o.store_id, outletId: o.outlet_id, productId: it.product_id, change: it.quantity, reason: 'refund', orderId: o.id, userId });
    }
  };

  r.post('/orders', allow(...STAFF, 'integration'), async (req, res) => {
    const b = parse(orderCreate, req.body);
    const storeId = req.auth.storeId;
    const outletId = await resolveOutlet(db, req, b.outlet_id, { required: true });
    const userId = req.auth.user ? req.auth.user.id : null;

    const id = await db.tx(async (t) => {
      const outlet = await t.one('SELECT active FROM outlets WHERE id = $1', [outletId]);
      if (!outlet.active) throw new HttpError(400, 'This outlet is closed (inactive)');
      if (b.customer_id && !await t.one('SELECT 1 FROM customers WHERE id = $1 AND store_id = $2', [b.customer_id, storeId])) throw notFound('Customer');

      const qty = new Map();
      for (const it of b.items) qty.set(it.product_id, (qty.get(it.product_id) || 0) + it.quantity);

      const lines = [];
      for (const [productId, quantity] of qty) {
        const p = await t.one(`SELECT p.*, COALESCE(op.price_override, p.price) AS sell_price FROM products p
          LEFT JOIN outlet_products op ON op.product_id = p.id AND op.outlet_id = $3
          WHERE p.id = $1 AND p.store_id = $2 AND p.active`, [productId, storeId, outletId]);
        if (!p) throw new HttpError(400, `Product ${productId} not found or inactive`);
        const lineTotal = p.sell_price * quantity;
        lines.push({ p, quantity, lineTotal, tax: Math.round((lineTotal * p.tax_rate) / 100) });
      }
      const subtotal = lines.reduce((s, l) => s + l.lineTotal, 0);
      const tax = lines.reduce((s, l) => s + l.tax, 0);
      if (b.discount > subtotal + tax) throw new HttpError(400, 'Discount is more than the bill amount');
      const total = subtotal + tax - b.discount;
      const paid = b.payments.reduce((s, p) => s + p.amount, 0);
      const cashPaid = b.payments.filter(p => p.method === 'cash').reduce((s, p) => s + p.amount, 0);
      if (paid > total && paid - total > cashPaid) throw new HttpError(400, 'Only cash can be more than the total (to give change)');

      // Locks this outlet's counter row, so two counters never get the same bill number.
      const inv = await t.one(`UPDATE outlets SET next_invoice_no = next_invoice_no + 1 WHERE id = $1
        RETURNING code, next_invoice_no - 1 AS no`, [outletId]);
      const invoiceNo = `${inv.code}-${String(inv.no).padStart(6, '0')}`;

      const o = await t.one(`INSERT INTO orders (store_id, outlet_id, invoice_no, customer_id, user_id, source, status, subtotal, discount, tax, total, paid, change_due, note)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`, [
        storeId, outletId, invoiceNo, b.customer_id ?? null, userId, req.auth.type === 'apikey' ? 'api' : 'pos',
        paid >= total ? 'paid' : 'pending', subtotal, b.discount, tax, total, Math.min(paid, total), Math.max(0, paid - total), b.note ?? null]);

      for (const l of lines) {
        await t.query(`INSERT INTO order_items (order_id, product_id, name, unit_price, cost, quantity, tax_rate, tax, line_total)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [o.id, l.p.id, l.p.name, l.p.sell_price, l.p.cost, l.quantity, l.p.tax_rate, l.tax, l.lineTotal]);
        if (l.p.track_stock) {
          await changeStock(t, { storeId, outletId, productId: l.p.id, change: -l.quantity, reason: 'sale', orderId: o.id, userId, name: l.p.name });
        }
      }
      for (const pay of b.payments) {
        await t.query('INSERT INTO payments (order_id, method, amount, reference) VALUES ($1,$2,$3,$4)', [o.id, pay.method, pay.amount, pay.reference ?? null]);
      }
      t.afterCommit(() => publish({ type: 'order.created', store_id: storeId, outlet_id: outletId,
        data: { id: o.id, invoice_no: invoiceNo, total, status: paid >= total ? 'paid' : 'pending' } }));
      return o.id;
    });
    res.status(201).json(await loadOrder(id, req));
  });

  // GET /orders?outlet_id=&status=&from=YYYY-MM-DD&to=&customer_id=&search=INV&limit=&offset=
  r.get('/orders', allow(...STAFF), async (req, res) => {
    const outletId = await resolveOutlet(db, req, req.query.outlet_id);
    const vals = [req.auth.storeId, outletId];
    const where = ['o.store_id = $1', '($2::int IS NULL OR o.outlet_id = $2)'];
    const add = (sql, v) => { vals.push(v); where.push(sql.replaceAll('?', '$' + vals.length)); };
    let tzParam;
    if (req.query.from || req.query.to) {
      vals.push((await db.one('SELECT timezone FROM stores WHERE id = $1', [req.auth.storeId])).timezone);
      tzParam = '$' + vals.length;
    }
    if (req.query.status) add('o.status = ?', req.query.status);
    if (req.query.customer_id) add('o.customer_id = ?', Number(req.query.customer_id));
    if (req.query.from) add(`(o.created_at AT TIME ZONE ${tzParam})::date >= ?::date`, req.query.from);
    if (req.query.to) add(`(o.created_at AT TIME ZONE ${tzParam})::date <= ?::date`, req.query.to);
    if (req.query.search) add('o.invoice_no ILIKE ?', `%${req.query.search}%`);
    vals.push(Math.min(Number(req.query.limit) || 50, 200), Number(req.query.offset) || 0);
    res.json(await db.many(`SELECT o.*, ot.name AS outlet_name, u.name AS cashier_name, c.name AS customer_name
      FROM orders o JOIN outlets ot ON ot.id = o.outlet_id LEFT JOIN users u ON u.id = o.user_id LEFT JOIN customers c ON c.id = o.customer_id
      WHERE ${where.join(' AND ')} ORDER BY o.id DESC LIMIT $${vals.length - 1} OFFSET $${vals.length}`, vals));
  });

  r.get('/orders/:id', allow(...STAFF), async (req, res) => res.json(await loadOrder(req.params.id, req)));

  // Plain-text receipt (58mm thermal printer, 32 chars wide)
  r.get('/orders/:id/receipt', allow(...STAFF), async (req, res) => {
    const o = await loadOrder(req.params.id, req);
    const s = await db.one('SELECT * FROM stores WHERE id = $1', [req.auth.storeId]);
    const ot = await db.one('SELECT * FROM outlets WHERE id = $1', [o.outlet_id]);
    const m = v => (v / 100).toFixed(2);
    const W = 32;
    const row = (l, rgt) => l.slice(0, W - rgt.length - 1).padEnd(W - rgt.length) + rgt;
    const center = t => t.slice(0, W).padStart(Math.floor((W + Math.min(t.length, W)) / 2)).padEnd(W);
    const when = new Date(o.created_at).toLocaleString('en-IN', { timeZone: s.timezone, dateStyle: 'short', timeStyle: 'short' });
    const lines = [center(s.name), center(ot.name)];
    if (s.settings.receipt_header) lines.push(center(s.settings.receipt_header));
    if (ot.address) lines.push(center(ot.address));
    if (ot.phone) lines.push(center('Ph: ' + ot.phone));
    if (ot.gstin || s.gstin) lines.push(center('GSTIN: ' + (ot.gstin || s.gstin)));
    lines.push('-'.repeat(W), row(o.invoice_no, when), '-'.repeat(W));
    for (const it of o.items) { lines.push(it.name.slice(0, W)); lines.push(row(`  ${it.quantity} x ${m(it.unit_price)}`, m(it.line_total))); }
    lines.push('-'.repeat(W), row('Subtotal', m(o.subtotal)), row('Tax', m(o.tax)));
    if (o.discount) lines.push(row('Discount', '-' + m(o.discount)));
    lines.push(row('TOTAL ' + s.currency, m(o.total)));
    for (const p of o.payments) lines.push(row('Paid (' + p.method + ')', m(p.amount)));
    if (o.change_due) lines.push(row('Change', m(o.change_due)));
    lines.push('-'.repeat(W), center(o.status === 'paid' ? (s.settings.receipt_footer || 'Thank you! Visit again') : 'STATUS: ' + o.status.toUpperCase()));
    res.type('text/plain').send(lines.join('\n') + '\n');
  });

  r.post('/orders/:id/payments', allow(...STAFF, 'integration'), async (req, res) => {
    const pay = parse(paymentSchema, req.body);
    await db.tx(async (t) => {
      const o = await loadOrder(req.params.id, req, t);
      await t.query('SELECT id FROM orders WHERE id = $1 FOR UPDATE', [o.id]);
      if (o.status !== 'pending') throw new HttpError(400, `Order is already ${o.status}`);
      const due = o.total - o.paid;
      if (pay.amount > due && pay.method !== 'cash') throw new HttpError(400, `Only ${due} paise is due`);
      await t.query('INSERT INTO payments (order_id, method, amount, reference) VALUES ($1,$2,$3,$4)', [o.id, pay.method, pay.amount, pay.reference ?? null]);
      const paid = o.paid + Math.min(pay.amount, due);
      const status = paid >= o.total ? 'paid' : 'pending';
      await t.query('UPDATE orders SET paid = $2, change_due = $3, status = $4 WHERE id = $1',
        [o.id, paid, Math.max(0, pay.amount - due), status]);
      t.afterCommit(() => publish({ type: 'order.updated', store_id: o.store_id, outlet_id: o.outlet_id,
        data: { id: o.id, invoice_no: o.invoice_no, total: o.total, status } }));
    });
    res.json(await loadOrder(req.params.id, req));
  });

  const finish = (fromStatus, toStatus, msg) => async (req, res) => {
    await db.tx(async (t) => {
      const o = await loadOrder(req.params.id, req, t);
      const locked = await t.one('UPDATE orders SET status = $2 WHERE id = $1 AND status = $3 RETURNING id', [o.id, toStatus, fromStatus]);
      if (!locked) throw new HttpError(400, msg);
      await putStockBack(t, o, req.auth.user.id);
      t.afterCommit(() => publish({ type: 'order.updated', store_id: o.store_id, outlet_id: o.outlet_id,
        data: { id: o.id, invoice_no: o.invoice_no, total: o.total, status: toStatus } }));
    });
    res.json(await loadOrder(req.params.id, req));
  };
  r.post('/orders/:id/cancel', allow(...STAFF), finish('pending', 'cancelled', 'Only pending orders can be cancelled. Use refund for paid orders.'));
  r.post('/orders/:id/refund', allow(...MANAGERS), finish('paid', 'refunded', 'Only paid orders can be refunded'));

  return r;
};
