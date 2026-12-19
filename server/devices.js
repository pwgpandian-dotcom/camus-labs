// Device heartbeats, live status page and tech-team contact.
// - Each tablet / phone running the POS posts a heartbeat every minute with its printer status.
// - /api/status?key=... feeds the shareable live status page (/status?key=...). No sales amounts are shown.
// - /api/support gives the tech team's WhatsApp / call number for the help button.
// Settings live in app_kv: 'status:key' (share key for the status page), 'support' ({"phone":"91XXXXXXXXXX","name":"Camus Labs"}).
module.exports.register = (app, { pool, auth, wrap, HttpError }) => {
  const kv = async (k) => {
    const [[r]] = await pool.query('SELECT v FROM app_kv WHERE k=?', [k]);
    if (!r) return null;
    try { return JSON.parse(r.v); } catch (_) { return r.v; }
  };
  const put = (k, v) => pool.query('INSERT INTO app_kv (k,v) VALUES (?,?) ON DUPLICATE KEY UPDATE v=VALUES(v)', [k, JSON.stringify(v)]);
  const clip = (s, n) => String(s == null ? '' : s).slice(0, n);
  const printer = (p) => (p && typeof p === 'object' ? {
    type: clip(p.type, 20), target: clip(p.target, 60), name: clip(p.name, 40),
    ok: clip(p.ok, 30), err: clip(p.err, 160), errAt: clip(p.errAt, 30),
  } : null);

  app.post('/api/device-heartbeat', auth('KITCHEN'), wrap(async (req, res) => {
    const b = req.body || {};
    const id = clip(b.device_id, 40).replace(/[^a-zA-Z0-9_-]/g, '');
    if (!id) throw new HttpError(400, 'device_id missing');
    const v = {
      id, bid: req.user.bid, user: clip(req.user.name, 40), role: req.user.role,
      label: clip(b.label, 40), app: clip(b.app, 20), version: clip(b.version, 20),
      view: clip(b.view, 20), visible: !!b.visible, lagMs: Math.max(0, Math.min(600000, Number(b.lagMs) || 0)),
      printers: { bill: printer(b.printers && b.printers.bill), kot: printer(b.printers && b.printers.kot) },
      at: new Date().toISOString(),
    };
    await put('device:' + req.user.bid + ':' + id, v);
    res.json({ ok: true });
  }));

  app.get('/api/support', auth('KITCHEN'), wrap(async (req, res) => {
    const s = (await kv('support')) || {};
    res.json({ phone: String(s.phone || process.env.SUPPORT_PHONE || '').replace(/\D/g, ''), name: s.name || 'Camus Labs' });
  }));

  app.get('/api/status', wrap(async (req, res) => {
    const key = await kv('status:key');
    if (!key || String(req.query.key || '') !== String(key)) throw new HttpError(403, 'Wrong or missing status key.');
    const [branches] = await pool.query('SELECT id, code, name FROM branches ORDER BY id');
    const [rows] = await pool.query("SELECT k, v FROM app_kv WHERE k LIKE 'device:%'");
    const devices = rows.map((r) => { try { return JSON.parse(r.v); } catch (_) { return null; } }).filter(Boolean);
    const out = [];
    for (const br of branches) {
      const [[last]] = await pool.query('SELECT MAX(created_at) AS last_at FROM bills WHERE branch_id=?', [br.id]);
      const [[kot]] = await pool.query('SELECT MAX(created_at) AS last_at FROM kots WHERE branch_id=?', [br.id]);
      out.push({ id: br.id, code: br.code, name: br.name, lastBill: last && last.last_at, lastKot: kot && kot.last_at, devices: devices.filter((d) => Number(d.bid) === Number(br.id)) });
    }
    const s = (await kv('support')) || {};
    res.set('Cache-Control', 'no-store');
    res.json({ now: new Date().toISOString(), branches: out, support: { phone: String(s.phone || process.env.SUPPORT_PHONE || '').replace(/\D/g, ''), name: s.name || 'Camus Labs' } });
  }));
};
