#!/usr/bin/env node
// Loads an Aurum "Download backup" file (Settings → Data backup, Owner PIN)
// into this server's database (schema "aurum"). Replaces the tables in the file.
//   node scripts/import-aurum-backup.js aurum-pos-backup-2026-12-18.json
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const fs = require('fs');
const { Pool } = require('pg');

const file = process.argv[2];
if (!file || !fs.existsSync(file)) {
  console.error('Backup file not found: ' + (file || '(none given)'));
  process.exit(1);
}
const SCHEMA = process.env.AURUM_SCHEMA || 'aurum';
const ISO_Z = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/;
const IST_MS = 5.5 * 3600 * 1000;

// The live app runs with TZ=Asia/Kolkata, so its times reach the file as UTC ("...Z").
// Columns are "timestamp without time zone" holding India time, so turn them back.
function toCell(v) {
  if (v === undefined) return null;
  if (typeof v === 'string' && ISO_Z.test(v)) {
    return new Date(Date.parse(v) + IST_MS).toISOString().replace('Z', '');
  }
  if (v !== null && typeof v === 'object') return JSON.stringify(v);
  return v;
}
const q = (s) => '"' + String(s).replace(/"/g, '""') + '"';

(async () => {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!data || typeof data.tables !== 'object') throw new Error('This is not an Aurum backup file.');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: false });
  const c = await pool.connect();
  const counts = {};
  try {
    await c.query('BEGIN');
    await c.query(`SET LOCAL search_path = ${q(SCHEMA)}`);
    await c.query('SAVEPOINT r');
    try { await c.query('SET LOCAL session_replication_role = replica'); } // skip FK order + triggers
    catch (e) { await c.query('ROLLBACK TO SAVEPOINT r'); }
    const existing = new Set((await c.query(
      'SELECT table_name FROM information_schema.tables WHERE table_schema=$1', [SCHEMA])).rows.map(r => r.table_name));
    const names = Object.keys(data.tables).filter(t => existing.has(t));
    const skipped = Object.keys(data.tables).filter(t => !existing.has(t));
    if (!names.length) throw new Error('No Aurum tables found. Start the server once first (start.sh).');
    await c.query(`TRUNCATE ${names.map(q).join(', ')} CASCADE`);
    for (const t of names) {
      const rows = data.tables[t] || [];
      counts[t] = rows.length;
      if (!rows.length) continue;
      const colInfo = (await c.query(
        `SELECT column_name, is_identity, identity_generation FROM information_schema.columns
         WHERE table_schema=$1 AND table_name=$2`, [SCHEMA, t])).rows;
      const cols = colInfo.map(r => r.column_name).filter(n => n in rows[0]);
      const always = colInfo.some(r => r.identity_generation === 'ALWAYS' && cols.includes(r.column_name));
      const per = Math.max(1, Math.floor(30000 / cols.length));
      for (let i = 0; i < rows.length; i += per) {
        const chunk = rows.slice(i, i + per), vals = [], ph = [];
        chunk.forEach((r, j) => {
          ph.push('(' + cols.map((col, k) => '$' + (j * cols.length + k + 1)).join(',') + ')');
          cols.forEach(col => vals.push(toCell(r[col])));
        });
        await c.query(`INSERT INTO ${q(t)} (${cols.map(q).join(',')})${always ? ' OVERRIDING SYSTEM VALUE' : ''} VALUES ${ph.join(',')}`, vals);
      }
      if (cols.includes('id')) {
        await c.query(`SELECT setval(s::regclass, GREATEST((SELECT COALESCE(MAX(id),0) FROM ${q(t)}),1))
          FROM pg_get_serial_sequence($1,'id') s WHERE s IS NOT NULL`, [SCHEMA + '.' + t]);
      }
    }
    await c.query('COMMIT');
    console.log('Imported from ' + (data.app || 'Aurum') + ' backup of ' + (data.exported_at || '?'));
    for (const [t, n] of Object.entries(counts)) console.log('  ' + t.padEnd(14) + n);
    if (skipped.length) console.log('  (not in this database, skipped: ' + skipped.join(', ') + ')');
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
    await pool.end();
  }
})().catch(e => { console.error('Import failed: ' + e.message); process.exit(1); });
