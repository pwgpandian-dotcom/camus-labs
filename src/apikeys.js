const crypto = require('crypto');
const hashKey = (key) => crypto.createHash('sha256').update(key).digest('hex');
// Creates a key. The full key is shown only ONCE; we keep only its hash.
async function createApiKey(runner, { storeId, name, outletId = null, userId = null }) {
  const key = 'pos_live_' + crypto.randomBytes(24).toString('base64url');
  const row = await runner.one(`INSERT INTO api_keys (store_id, name, prefix, key_hash, outlet_id, created_by)
    VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, name, prefix, outlet_id, created_at`,
    [storeId, name, key.slice(0, 14), hashKey(key), outletId, userId]);
  return { ...row, key };
}
module.exports = { hashKey, createApiKey };
