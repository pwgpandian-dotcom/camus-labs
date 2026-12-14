// Branch-level printer preset: a manager saves one tablet's printer setup; other tablets of the branch load it after login.
module.exports.register = (app, { pool, auth, wrap, HttpError }) => {
  const key = (bid) => 'printers:' + bid;
  app.get('/api/printer-preset', auth('CASHIER'), wrap(async (req, res) => {
    const [[r]] = await pool.query('SELECT v FROM app_kv WHERE k=?', [key(req.user.bid)]);
    let preset = null; try { preset = r ? JSON.parse(r.v) : null; } catch (_) {}
    res.json({ preset });
  }));
  app.post('/api/printer-preset', auth('MANAGER'), wrap(async (req, res) => {
    const p = req.body && req.body.preset;
    if (!p || typeof p !== 'object') throw new HttpError(400, 'Nothing to save.');
    const v = JSON.stringify(p);
    if (v.length > 4000) throw new HttpError(400, 'Too large.');
    await pool.query('INSERT INTO app_kv (k,v) VALUES (?,?) ON DUPLICATE KEY UPDATE v=VALUES(v)', [key(req.user.bid), v]);
    res.json({ ok: true });
  }));
};
