// Records every successful change (POST/PUT/PATCH/DELETE) in audit_logs.
// Passwords and secrets are removed before saving.
const HIDE = /password|secret|token|key/i;
function clean(body) {
  if (!body || typeof body !== 'object') return null;
  return JSON.parse(JSON.stringify(body, (k, v) => (k && HIDE.test(k) ? '[hidden]' : v)));
}

function audit(db) {
  return (req, res, next) => {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
    res.on('finish', () => {
      if (!req.auth || res.statusCode >= 400) return;
      db.query(`INSERT INTO audit_logs (store_id, outlet_id, user_id, api_key_id, action, status, body, ip)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [
        req.auth.storeId, req.auth.outletId ?? (Number(req.body?.outlet_id) || null), req.auth.user?.id ?? null,
        req.auth.apiKeyId ?? null, `${req.method} ${req.baseUrl}${req.path}`, res.statusCode,
        req.is('multipart/form-data') ? null : clean(req.body), req.ip,
      ]).catch((e) => console.error('audit log failed', e.message));
    });
    next();
  };
}
module.exports = { audit };
