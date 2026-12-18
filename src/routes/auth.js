const express = require('express');
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const { parse } = require('../validate');
const { HttpError } = require('../errors');
const { signToken } = require('../middleware/auth');
const { createApiKey } = require('../apikeys');

const registerSchema = z.object({
  store: z.object({
    name: z.string().min(1),
    slug: z.string().regex(/^[a-z0-9-]+$/, 'lowercase letters, numbers, dashes').min(2),
    currency: z.string().length(3).default('INR'),
    timezone: z.string().default('Asia/Kolkata'),
    gstin: z.string().optional(),
  }),
  owner: z.object({ name: z.string().min(1), email: z.string().email(), password: z.string().min(8) }),
  // First outlet is created automatically
  outlet: z.object({ name: z.string().min(1), code: z.string().min(1).max(10), address: z.string().optional(), phone: z.string().optional() })
    .default({ name: 'Main Outlet', code: 'MAIN' }),
});

const loginSchema = z.object({ store: z.string().min(1), email: z.string().email(), password: z.string().min(1) });

const publicUser = async (db, id) => db.one(
  `SELECT u.id, u.name, u.email, u.role, u.store_id, u.outlet_id, o.name AS outlet_name, s.name AS store_name, s.slug AS store_slug
   FROM users u JOIN stores s ON s.id = u.store_id LEFT JOIN outlets o ON o.id = u.outlet_id WHERE u.id = $1`, [id]);

module.exports = (db) => {
  const r = express.Router();

  r.post('/register', async (req, res) => {
    if (process.env.ALLOW_REGISTRATION === 'false') throw new HttpError(403, 'Registration is closed');
    const b = parse(registerSchema, req.body);
    if (await db.one('SELECT 1 FROM stores WHERE slug = $1', [b.store.slug])) throw new HttpError(409, 'Store slug already taken');
    const { userId, apiKey } = await db.tx(async (t) => {
      const s = await t.one(`INSERT INTO stores (name, slug, currency, timezone, gstin) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [b.store.name, b.store.slug, b.store.currency, b.store.timezone, b.store.gstin ?? null]);
      await t.query('INSERT INTO outlets (store_id, name, code, address, phone) VALUES ($1,$2,$3,$4,$5)',
        [s.id, b.outlet.name, b.outlet.code.toUpperCase(), b.outlet.address ?? null, b.outlet.phone ?? null]);
      const u = await t.one(`INSERT INTO users (store_id, name, email, password_hash, role) VALUES ($1,$2,$3,$4,'owner') RETURNING id`,
        [s.id, b.owner.name, b.owner.email.toLowerCase(), bcrypt.hashSync(b.owner.password, 10)]);
      const k = await createApiKey(t, { storeId: s.id, name: 'Default key', userId: u.id });
      return { userId: u.id, apiKey: k.key };
    });
    const user = await publicUser(db, userId);
    res.status(201).json({ token: signToken(user), user, api_key: apiKey });
  });

  r.post('/login', async (req, res) => {
    const b = parse(loginSchema, req.body);
    const u = await db.one(`SELECT u.* FROM users u JOIN stores s ON s.id = u.store_id WHERE s.slug = $1 AND u.email = $2`,
      [b.store, b.email.toLowerCase()]);
    if (!u || !u.active || !bcrypt.compareSync(b.password, u.password_hash)) throw new HttpError(401, 'Wrong store, email or password');
    res.json({ token: signToken(u), user: await publicUser(db, u.id) });
  });

  r.publicUser = publicUser;
  return r;
};
