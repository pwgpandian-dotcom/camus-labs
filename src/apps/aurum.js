// Hosts the Aurum Cafe POS (apps/aurum) inside this server.
//
//  - Same PostgreSQL database as the rest of the server, in its own schema "aurum"
//    (so its tables like "orders" never clash with the main POS tables).
//  - Served on its own domain (AURUM_HOSTS) and/or its own port (AURUM_PORT) because the
//    Aurum tablet app calls "/api/..." on the same origin it was loaded from.
//  - Realtime: Aurum used Supabase Realtime. We now run a compatible hub in this process,
//    so Supabase is not needed any more.
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { createPhoenixHub } = require('./phoenix');

const AURUM_DIR = path.join(__dirname, '..', '..', 'apps', 'aurum', 'server');

function withSearchPath(url, schema) {
  const u = new URL(url);
  // Aurum stores India local time, so its DB session must use the Asia/Kolkata time zone
  u.searchParams.set('options', `-c search_path=${schema} -c TimeZone=${process.env.AURUM_TZ || 'Asia/Kolkata'}`);
  return u.toString();
}

async function loadAurum({ db, env = process.env }) {
  const schema = env.AURUM_SCHEMA || 'aurum';
  if (!/^[a-z_][a-z0-9_]*$/.test(schema)) throw new Error('AURUM_SCHEMA must be a simple name');
  const baseUrl = env.AURUM_DATABASE_URL || env.DATABASE_URL;
  const aurumUrl = env.AURUM_DATABASE_URL ? baseUrl : withSearchPath(baseUrl, schema);

  // 1. Create Aurum's tables (safe to run every start)
  const sql = fs.readFileSync(path.join(AURUM_DIR, 'schema.pg.sql'), 'utf8');
  await db.tx(async (t) => {
    await t.query(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
    await t.query(`SET LOCAL search_path TO ${schema}`);
    await t.query(sql);
  });

  // 2. Realtime hub that replaces Supabase Realtime
  const rtKey = env.AURUM_RT_KEY || crypto.createHash('sha256').update('rt:' + (env.APP_SECRET || env.JWT_SECRET || 'dev')).digest('hex').slice(0, 40);
  const hub = createPhoenixHub({ key: rtKey });
  const publicUrl = (env.AURUM_PUBLIC_URL || `http://localhost:${env.AURUM_PORT || 4100}`).replace(/\/$/, '');
  process.env.SUPABASE_URL = publicUrl;  // Aurum gives this to tablets as the realtime address
  process.env.SUPABASE_KEY = rtKey;
  if (!process.env.APP_SECRET) process.env.APP_SECRET = env.JWT_SECRET || 'dev-only-change-me';

  // Aurum's server sends broadcasts with fetch(SUPABASE_URL + "/realtime/v1/api/broadcast").
  // Answer those inside this process instead of going over the network.
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input?.url;
    if (url && url.startsWith(publicUrl) && url.endsWith('/realtime/v1/api/broadcast')) {
      try { hub.broadcast(JSON.parse(init?.body || '{}').messages); } catch (e) { console.error('aurum realtime:', e.message); }
      return new Response('{}', { status: 202, headers: { 'content-type': 'application/json' } });
    }
    return realFetch(input, init);
  };

  // 3. Load Aurum's Express app with its own database URL (it reads DATABASE_URL while loading)
  const saved = process.env.DATABASE_URL;
  process.env.DATABASE_URL = aurumUrl;
  let app, aurumDb, finance;
  try {
    app = require(path.join(AURUM_DIR, 'index.js'));
    aurumDb = require(path.join(AURUM_DIR, 'db.js'));
    finance = require(path.join(AURUM_DIR, 'finance.js'));
  } finally {
    process.env.DATABASE_URL = saved;
  }
  // (inventory tables come from schema.pg.sql; ensureInventory() is the MySQL/laptop version)
  try { await finance.ensureFinance(aurumDb.pool, true); } catch (e) { console.error('aurum finance setup:', e.message); }

  const hosts = (env.AURUM_HOSTS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  const isAurumHost = (req) => hosts.includes(String(req.headers.host || '').toLowerCase().split(':')[0]);

  return { app, hub, pool: aurumDb.pool, schema, isAurumHost, close: () => { hub.close(); globalThis.fetch = realFetch; return aurumDb.pool.end(); } };
}

module.exports = { loadAurum };
