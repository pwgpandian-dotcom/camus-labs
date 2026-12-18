// Store settings, outlets, staff
const express = require('express');
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const { parse } = require('../validate');
const { HttpError, notFound } = require('../errors');
const { allow, STAFF, MANAGERS } = require('../middleware/auth');
const { unique, setClause } = require('../util');
const { createApiKey } = require('../apikeys');

const storeUpdate = z.object({
  name: z.string().min(1), currency: z.string().length(3), timezone: z.string(), gstin: z.string().nullable(),
  settings: z.object({
    receipt_header: z.string().max(200).optional(),
    receipt_footer: z.string().max(200).optional(),
  }).optional(),
}).partial();

const outletSchema = z.object({
  name: z.string().min(1), code: z.string().min(1).max(10).transform(s => s.toUpperCase()),
  address: z.string().nullable().optional(), phone: z.string().nullable().optional(),
  gstin: z.string().nullable().optional(), active: z.boolean().optional(),
});

const userCreate = z.object({
  name: z.string().min(1), email: z.string().email(), password: z.string().min(8),
  role: z.enum(['manager', 'cashier']), outlet_id: z.number().int().nullable().optional(),
});
const userUpdate = z.object({
  name: z.string().min(1), role: z.enum(['manager', 'cashier']), active: z.boolean(),
  password: z.string().min(8), outlet_id: z.number().int().nullable(),
}).partial();

module.exports = (db) => {
  const r = express.Router();
  const { publicUser } = require('./auth')(db);

  const checkOutlet = async (id, storeId) => {
    if (id == null) return;
    if (!await db.one('SELECT 1 FROM outlets WHERE id = $1 AND store_id = $2', [id, storeId])) throw notFound('Outlet');
  };

  r.get('/me', allow(...STAFF), async (req, res) => res.json(await publicUser(db, req.auth.user.id)));

  r.get('/store', allow(...STAFF), async (req, res) => {
    const cols = req.auth.role === 'owner' ? '*' : 'id, name, slug, currency, timezone, gstin';
    res.json(await db.one(`SELECT ${cols} FROM stores WHERE id = $1`, [req.auth.storeId]));
  });

  r.patch('/store', allow('owner'), async (req, res) => {
    const b = parse(storeUpdate, req.body);
    if (b.settings) { // merge, so you can update one setting at a time
      await db.query(`UPDATE stores SET settings = settings || $2::jsonb WHERE id = $1`, [req.auth.storeId, JSON.stringify(b.settings)]);
      delete b.settings;
    }
    if (Object.keys(b).length) {
      const [set, vals] = setClause(b, 2);
      await db.query(`UPDATE stores SET ${set} WHERE id = $1`, [req.auth.storeId, ...vals]);
    }
    res.json(await db.one('SELECT * FROM stores WHERE id = $1', [req.auth.storeId]));
  });

  // ---- API keys (like Supabase project keys) ----
  r.get('/api-keys', allow('owner'), async (req, res) => {
    res.json(await db.many(`SELECT k.id, k.name, k.prefix, k.outlet_id, o.name AS outlet_name, k.last_used_at, k.revoked_at, k.created_at
      FROM api_keys k LEFT JOIN outlets o ON o.id = k.outlet_id WHERE k.store_id = $1 ORDER BY k.id DESC`, [req.auth.storeId]));
  });
  r.post('/api-keys', allow('owner'), async (req, res) => {
    const b = parse(z.object({ name: z.string().min(1), outlet_id: z.number().int().nullable().optional() }), req.body);
    await checkOutlet(b.outlet_id, req.auth.storeId);
    const k = await createApiKey(db, { storeId: req.auth.storeId, name: b.name, outletId: b.outlet_id ?? null, userId: req.auth.user.id });
    res.status(201).json({ ...k, warning: 'Copy this key now. It will not be shown again.' });
  });
  r.delete('/api-keys/:id', allow('owner'), async (req, res) => {
    const x = await db.query('UPDATE api_keys SET revoked_at = now() WHERE id = $1 AND store_id = $2 AND revoked_at IS NULL', [req.params.id, req.auth.storeId]);
    if (!x.rowCount) throw notFound('API key');
    res.status(204).end();
  });

  // ---- Audit log ----
  // GET /audit-logs?user_id=&outlet_id=&action=orders&limit=&offset=
  r.get('/audit-logs', allow('owner'), async (req, res) => {
    const vals = [req.auth.storeId, req.query.user_id ? Number(req.query.user_id) : null,
      req.query.outlet_id ? Number(req.query.outlet_id) : null, req.query.action ? `%${req.query.action}%` : null,
      Math.min(Number(req.query.limit) || 100, 500), Number(req.query.offset) || 0];
    res.json(await db.many(`SELECT a.*, u.name AS user_name, k.name AS api_key_name FROM audit_logs a
      LEFT JOIN users u ON u.id = a.user_id LEFT JOIN api_keys k ON k.id = a.api_key_id
      WHERE a.store_id = $1 AND ($2::int IS NULL OR a.user_id = $2) AND ($3::int IS NULL OR a.outlet_id = $3)
        AND ($4::text IS NULL OR a.action ILIKE $4)
      ORDER BY a.id DESC LIMIT $5 OFFSET $6`, vals));
  });

  // ---- Outlets ----
  r.get('/outlets', allow(...STAFF, 'integration'), async (req, res) => {
    const own = req.auth.outletId;
    res.json(await db.many(`SELECT id, name, code, address, phone, gstin, active FROM outlets
      WHERE store_id = $1 AND ($2::int IS NULL OR id = $2) ORDER BY id`, [req.auth.storeId, own]));
  });

  r.post('/outlets', allow('owner'), async (req, res) => {
    const b = parse(outletSchema, req.body);
    const o = await unique(db.one(`INSERT INTO outlets (store_id, name, code, address, phone, gstin, active)
      VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [req.auth.storeId, b.name, b.code, b.address ?? null, b.phone ?? null, b.gstin ?? null, b.active ?? true]), 'Outlet code already used');
    res.status(201).json(o);
  });

  r.patch('/outlets/:id', allow('owner'), async (req, res) => {
    await checkOutlet(Number(req.params.id), req.auth.storeId);
    const b = parse(outletSchema.partial(), req.body);
    if (Object.keys(b).length) {
      const [set, vals] = setClause(b, 2);
      await unique(db.query(`UPDATE outlets SET ${set} WHERE id = $1`, [req.params.id, ...vals]), 'Outlet code already used');
    }
    res.json(await db.one('SELECT * FROM outlets WHERE id = $1', [req.params.id]));
  });

  // ---- Staff ----
  const userCols = `u.id, u.name, u.email, u.role, u.active, u.outlet_id, o.name AS outlet_name, u.created_at`;
  r.get('/users', allow(...MANAGERS), async (req, res) => {
    res.json(await db.many(`SELECT ${userCols} FROM users u LEFT JOIN outlets o ON o.id = u.outlet_id
      WHERE u.store_id = $1 AND ($2::int IS NULL OR u.outlet_id = $2) ORDER BY u.id`, [req.auth.storeId, req.auth.outletId]));
  });

  r.post('/users', allow('owner'), async (req, res) => {
    const b = parse(userCreate, req.body);
    if (b.role === 'cashier' && !b.outlet_id) throw new HttpError(400, 'A cashier must belong to an outlet (outlet_id)');
    await checkOutlet(b.outlet_id, req.auth.storeId);
    const u = await unique(db.one(`INSERT INTO users (store_id, outlet_id, name, email, password_hash, role)
      VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [req.auth.storeId, b.outlet_id ?? null, b.name, b.email.toLowerCase(), bcrypt.hashSync(b.password, 10), b.role]),
      'Email already used in this store');
    res.status(201).json(await db.one(`SELECT ${userCols} FROM users u LEFT JOIN outlets o ON o.id = u.outlet_id WHERE u.id = $1`, [u.id]));
  });

  r.patch('/users/:id', allow('owner'), async (req, res) => {
    const u = await db.one('SELECT * FROM users WHERE id = $1 AND store_id = $2', [req.params.id, req.auth.storeId]);
    if (!u) throw notFound('User');
    if (u.role === 'owner') throw new HttpError(400, 'Owner account cannot be changed here');
    const b = parse(userUpdate, req.body);
    if ('outlet_id' in b) await checkOutlet(b.outlet_id, req.auth.storeId);
    const set = { ...b };
    if (set.password) { set.password_hash = bcrypt.hashSync(set.password, 10); delete set.password; }
    if ((set.role ?? u.role) === 'cashier' && !('outlet_id' in set ? set.outlet_id : u.outlet_id)) {
      throw new HttpError(400, 'A cashier must belong to an outlet');
    }
    if (Object.keys(set).length) {
      const [s, vals] = setClause(set, 2);
      await db.query(`UPDATE users SET ${s} WHERE id = $1`, [u.id, ...vals]);
    }
    res.json(await db.one(`SELECT ${userCols} FROM users u LEFT JOIN outlets o ON o.id = u.outlet_id WHERE u.id = $1`, [u.id]));
  });

  return r;
};
