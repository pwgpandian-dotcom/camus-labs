// PostgreSQL connection + small helpers.
// One central database in the cloud -> all 10 outlets read/write the same data in real time.
const { Pool, types } = require('pg');
const fs = require('fs');
const path = require('path');

// Postgres returns BIGINT / NUMERIC as strings (to be safe with huge numbers).
// Our amounts (paise) fit safely in JS numbers, so convert them back to numbers.
types.setTypeParser(20, v => Number(v));   // int8 / bigint (COUNT, SUM)
types.setTypeParser(1700, v => Number(v)); // numeric (tax_rate)

function wrap(runner) {
  return {
    query: (sql, params = []) => runner.query(sql, params),
    one: async (sql, params = []) => (await runner.query(sql, params)).rows[0] || null,
    many: async (sql, params = []) => (await runner.query(sql, params)).rows,
  };
}

function createDb(connectionString = process.env.DATABASE_URL) {
  const pool = new Pool({
    connectionString,
    ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    max: Number(process.env.DB_POOL_SIZE) || 10,
  });
  const db = wrap(pool);
  db.pool = pool;

  // Run fn inside a transaction: all queries succeed together, or all are rolled back.
  db.tx = async (fn) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const t = wrap(client);
      const after = [];
      t.afterCommit = (cb) => after.push(cb); // e.g. send realtime event only if saved
      const result = await fn(t);
      await client.query('COMMIT');
      for (const cb of after) { try { cb(); } catch (e) { console.error(e); } }
      return result;
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  };

  db.migrate = async () => {
    const sql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
    await pool.query(sql);
  };
  db.close = () => pool.end();
  return db;
}

module.exports = { createDb };
