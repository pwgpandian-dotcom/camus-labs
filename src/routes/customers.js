const express = require('express');
const { z } = require('zod');
const { parse } = require('../validate');
const { notFound } = require('../errors');
const { allow, STAFF } = require('../middleware/auth');
const { unique, setClause } = require('../util');

const customerSchema = z.object({
  name: z.string().min(1),
  phone: z.string().min(5).nullable().optional(),
  email: z.string().email().nullable().optional(),
  notes: z.string().nullable().optional(),
});

module.exports = (db) => {
  const r = express.Router();
  const get = async (id, store) => {
    const c = await db.one('SELECT * FROM customers WHERE id = $1 AND store_id = $2', [id, store]);
    if (!c) throw notFound('Customer');
    return c;
  };

  r.get('/customers', allow(...STAFF), async (req, res) => {
    const q = `%${req.query.search || ''}%`;
    res.json(await db.many(`SELECT * FROM customers WHERE store_id = $1 AND (name ILIKE $2 OR COALESCE(phone,'') ILIKE $2)
      ORDER BY name LIMIT 100`, [req.auth.storeId, q]));
  });

  r.get('/customers/:id', allow(...STAFF), async (req, res) => {
    const c = await get(req.params.id, req.auth.storeId);
    const stats = await db.one(`SELECT COUNT(*) AS orders, COALESCE(SUM(total),0) AS total_spent FROM orders
      WHERE customer_id = $1 AND status = 'paid'`, [c.id]);
    res.json({ ...c, ...stats });
  });

  r.post('/customers', allow(...STAFF, 'integration'), async (req, res) => {
    const b = parse(customerSchema, req.body);
    res.status(201).json(await unique(db.one(`INSERT INTO customers (store_id, name, phone, email, notes) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [req.auth.storeId, b.name, b.phone ?? null, b.email ?? null, b.notes ?? null]), 'Phone number already used'));
  });

  r.patch('/customers/:id', allow(...STAFF), async (req, res) => {
    const c = await get(req.params.id, req.auth.storeId);
    const b = parse(customerSchema.partial(), req.body);
    if (Object.keys(b).length) {
      const [set, vals] = setClause(b, 2);
      await unique(db.query(`UPDATE customers SET ${set} WHERE id = $1`, [c.id, ...vals]), 'Phone number already used');
    }
    res.json(await get(c.id, req.auth.storeId));
  });

  return r;
};
