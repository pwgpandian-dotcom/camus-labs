// Two ways to call the API:
// 1. Staff login  -> "Authorization: Bearer <JWT>"  (desktop app / POS billing screen)
// 2. Project key  -> "x-api-key: <store api key>"     (your websites / other backends)
//
// Outlet rule:
//   - Staff with an outlet (outlet cashier / outlet manager) only see THEIR outlet.
//   - Head-office staff (outlet_id = null) and API keys can pick any outlet with ?outlet_id= / body.outlet_id.
const jwt = require('jsonwebtoken');
const { HttpError } = require('../errors');
const { hashKey } = require('../apikeys');

const secret = () => process.env.JWT_SECRET || 'dev-only-change-me';

function signToken(user) {
  return jwt.sign({ sub: user.id }, secret(), { expiresIn: process.env.JWT_EXPIRES_IN || '12h' });
}

function authenticate(db) {
  return async (req, _res, next) => {
    const header = req.get('authorization') || '';
    const apiKey = req.get('x-api-key');
    if (header.startsWith('Bearer ')) {
      let payload;
      try { payload = jwt.verify(header.slice(7), secret()); } catch { throw new HttpError(401, 'Invalid or expired token'); }
      const user = await db.one('SELECT id, store_id, outlet_id, role, active, name, email FROM users WHERE id = $1', [payload.sub]);
      if (!user || !user.active) throw new HttpError(401, 'User disabled or missing');
      req.auth = { type: 'user', storeId: user.store_id, outletId: user.outlet_id, role: user.role, user };
      return next();
    }
    if (apiKey) {
      const k = await db.one('SELECT id, store_id, outlet_id FROM api_keys WHERE key_hash = $1 AND revoked_at IS NULL', [hashKey(apiKey)]);
      if (!k) throw new HttpError(401, 'Invalid or revoked API key');
      db.query('UPDATE api_keys SET last_used_at = now() WHERE id = $1', [k.id]).catch(() => {});
      req.auth = { type: 'apikey', storeId: k.store_id, outletId: k.outlet_id, role: 'integration', user: null, apiKeyId: k.id };
      return next();
    }
    throw new HttpError(401, 'Login required');
  };
}

// Used by the realtime websocket (no Express req there)
async function authFromCredentials(db, { token, apiKey }) {
  const fake = { get: (h) => (h === 'authorization' && token ? 'Bearer ' + token : h === 'x-api-key' ? apiKey : undefined) };
  await new Promise((resolve, reject) => authenticate(db)(fake, null, resolve).catch(reject));
  return fake.auth;
}

function allow(...roles) {
  return (req, _res, next) => {
    if (!req.auth || !roles.includes(req.auth.role)) throw new HttpError(403, 'You do not have permission for this action');
    next();
  };
}

// Decide which outlet a request is about. Returns outlet id, or null = "all outlets".
async function resolveOutlet(db, req, requested, { required = false } = {}) {
  const want = requested === undefined || requested === null || requested === '' ? null : Number(requested);
  if (req.auth.outletId) {
    if (want && want !== req.auth.outletId) throw new HttpError(403, 'You can only access your own outlet');
    return req.auth.outletId;
  }
  if (want) {
    const o = await db.one('SELECT id, active FROM outlets WHERE id = $1 AND store_id = $2', [want, req.auth.storeId]);
    if (!o) throw new HttpError(404, 'Outlet not found');
    return o.id;
  }
  if (required) throw new HttpError(400, 'outlet_id is required');
  return null;
}

const STAFF = ['owner', 'manager', 'cashier'];
const MANAGERS = ['owner', 'manager'];

module.exports = { authFromCredentials, authenticate, allow, signToken, resolveOutlet, STAFF, MANAGERS };
