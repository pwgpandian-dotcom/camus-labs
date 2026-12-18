const { HttpError } = require('./errors');
// Turn a Postgres unique-violation into a friendly 409.
async function unique(promise, message) {
  try { return await promise; } catch (e) {
    if (e.code === '23505') throw new HttpError(409, message);
    throw e;
  }
}
// Build "SET a = $2, b = $3" from an object. Returns [sqlFragment, values].
function setClause(obj, start = 1) {
  const keys = Object.keys(obj);
  return [keys.map((k, i) => `${k} = $${i + start}`).join(', '), keys.map(k => obj[k])];
}
module.exports = { unique, setClause };
