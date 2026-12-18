// MCP connector: lets Claude (or any MCP client) talk to your POS.
// URL:   https://YOUR-SERVER/mcp/<MCP_KEY>      (or /mcp with header "Authorization: Bearer <MCP_KEY>")
// Ask Claude things like "today's sales in all branches", "top 10 items this week",
// "mark Cold Coffee sold out in HSR", "set Aurum Chai price to 45".
const crypto = require('crypto');
const { z } = require('zod');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');

const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const dateArg = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD');
const json = (data) => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });

function buildServer(aurum) {
  const server = new McpServer({ name: 'aurum-pos', version: '1.0.0' });
  const q = async (sql, params = []) => (await aurum.pool.query(sql, params))[0];

  const branchId = async (code) => {
    if (!code) return null;
    const [b] = await q('SELECT id FROM branches WHERE code = ?', [String(code).toUpperCase()]);
    if (!b) throw new Error(`No branch with code ${code}. Use list_branches.`);
    return b.id;
  };
  const range = (a) => ({ from: a.from || today(), to: a.to || a.from || today() });
  // Tell the tablets to reload the menu (same realtime topic Aurum uses)
  const notifyMenu = (bids) => {
    const secret = process.env.APP_SECRET || 'aurum';
    aurum.hub.broadcast(bids.map((id) => ({
      topic: 'aurum-' + id + '-' + crypto.createHmac('sha256', secret).update('rt' + id).digest('hex').slice(0, 20),
      event: 'menu:changed', payload: { d: {} },
    })));
  };
  const audit = (bid, action, detail) => q('INSERT INTO audit_logs (branch_id, staff_id, action, detail) VALUES (?, NULL, ?, ?)', [bid, action, JSON.stringify(detail)]);

  server.registerTool('list_branches', { description: 'List all cafe branches (code, name, GST rate, daily target).', inputSchema: {} },
    async () => json(await q('SELECT id, code, name, address, phone, gst_rate, daily_target, active FROM branches ORDER BY id')));

  server.registerTool('sales_report', {
    description: 'Sales summary per branch for a date range (default today, India time): bills, sales, cash/UPI/card split, due (credit) bills, cancelled bills, discount and GST.',
    inputSchema: { branch_code: z.string().optional(), from: dateArg.optional(), to: dateArg.optional() },
  }, async (a) => {
    const { from, to } = range(a); const bid = await branchId(a.branch_code);
    const rows = await q(`SELECT br.code, br.name,
        COUNT(*) FILTER (WHERE b.status <> 'CANCELLED') AS bills,
        COALESCE(SUM(b.total) FILTER (WHERE b.status <> 'CANCELLED'), 0) AS sales,
        COALESCE(SUM(b.cash_amt) FILTER (WHERE b.status = 'PAID'), 0) AS cash,
        COALESCE(SUM(b.upi_amt) FILTER (WHERE b.status = 'PAID'), 0) AS upi,
        COALESCE(SUM(b.card_amt) FILTER (WHERE b.status = 'PAID'), 0) AS card,
        COALESCE(SUM(b.total) FILTER (WHERE b.pay_mode IN ('SWIGGY','ZOMATO') AND b.status <> 'CANCELLED'), 0) AS online_aggregators,
        COUNT(*) FILTER (WHERE b.status = 'DUE') AS due_bills,
        COALESCE(SUM(b.total) FILTER (WHERE b.status = 'DUE'), 0) AS due_amount,
        COUNT(*) FILTER (WHERE b.status = 'CANCELLED') AS cancelled_bills,
        COALESCE(SUM(b.discount) FILTER (WHERE b.status <> 'CANCELLED'), 0) AS discount,
        COALESCE(SUM(b.cgst + b.sgst) FILTER (WHERE b.status <> 'CANCELLED'), 0) AS gst
      FROM branches br LEFT JOIN bills b ON b.branch_id = br.id AND b.created_at >= ?::date AND b.created_at < ?::date + 1
      WHERE (?::int IS NULL OR br.id = ?::int) GROUP BY br.id ORDER BY sales DESC`, [from, to, bid, bid]);
    return json({ from, to, branches: rows });
  });

  server.registerTool('top_items', {
    description: 'Best selling menu items by quantity for a date range (default today).',
    inputSchema: { branch_code: z.string().optional(), from: dateArg.optional(), to: dateArg.optional(), limit: z.number().int().min(1).max(100).optional() },
  }, async (a) => {
    const { from, to } = range(a); const bid = await branchId(a.branch_code);
    return json({ from, to, items: await q(`SELECT oi.name, SUM(oi.qty) AS qty, SUM(oi.qty * oi.price) AS sales
      FROM order_items oi JOIN bills b ON b.order_id = oi.order_id
      WHERE b.status <> 'CANCELLED' AND b.created_at >= ?::date AND b.created_at < ?::date + 1 AND (?::int IS NULL OR b.branch_id = ?::int)
      GROUP BY oi.name ORDER BY qty DESC LIMIT ?`, [from, to, bid, bid, a.limit || 10]) });
  });

  server.registerTool('list_bills', {
    description: 'List bills of one day (default today). Filter by status PAID/DUE/CANCELLED or search bill number / customer phone.',
    inputSchema: { branch_code: z.string().optional(), date: dateArg.optional(), status: z.enum(['PAID', 'DUE', 'CANCELLED']).optional(), search: z.string().optional() },
  }, async (a) => {
    const bid = await branchId(a.branch_code); const d = a.date || today();
    return json(await q(`SELECT b.bill_no, br.code AS branch, b.total, b.pay_mode, b.status, b.cancel_reason, b.created_at, o.order_type, o.customer_name, o.customer_phone
      FROM bills b JOIN orders o ON o.id = b.order_id JOIN branches br ON br.id = b.branch_id
      WHERE (?::int IS NULL OR b.branch_id = ?::int) AND (?::text IS NULL OR b.status = ?::text)
        AND (CASE WHEN ?::text IS NULL THEN b.created_at >= ?::date AND b.created_at < ?::date + 1
             ELSE (b.bill_no LIKE '%' || ?::text || '%' OR o.customer_phone LIKE '%' || ?::text || '%') END)
      ORDER BY b.id DESC LIMIT 100`, [bid, bid, a.status || null, a.status || null, a.search || null, d, d, a.search || null, a.search || null]));
  });

  server.registerTool('get_bill', { description: 'Full details of one bill with its items.', inputSchema: { bill_no: z.string() } }, async (a) => {
    const [b] = await q(`SELECT b.*, o.order_type, o.customer_name, o.customer_phone, s.name AS cashier FROM bills b
      JOIN orders o ON o.id = b.order_id JOIN staff s ON s.id = b.cashier_id WHERE b.bill_no = ?`, [a.bill_no]);
    if (!b) return json({ error: 'Bill not found' });
    b.items = await q('SELECT name, price, qty, note FROM order_items WHERE order_id = ? ORDER BY id', [b.order_id]);
    return json(b);
  });

  server.registerTool('running_orders', { description: 'Open (not yet billed) orders and tables right now.', inputSchema: { branch_code: z.string().optional() } }, async (a) => {
    const bid = await branchId(a.branch_code);
    return json(await q(`SELECT br.code AS branch, o.id, o.order_type, t.label AS table_label, o.pax, o.created_at,
        (SELECT COALESCE(SUM(qty * price), 0) FROM order_items WHERE order_id = o.id) AS amount
      FROM orders o JOIN branches br ON br.id = o.branch_id LEFT JOIN dining_tables t ON t.id = o.table_id
      WHERE o.status = 'OPEN' AND (?::int IS NULL OR o.branch_id = ?::int) ORDER BY o.created_at`, [bid, bid]));
  });

  server.registerTool('menu', {
    description: 'Menu of a branch with price and availability (sold out or not).',
    inputSchema: { branch_code: z.string(), search: z.string().optional() },
  }, async (a) => {
    const bid = await branchId(a.branch_code);
    return json(await q(`SELECT i.code, i.name, c.name AS category, COALESCE(bi.price_override, i.price) AS price, i.price AS base_price,
        COALESCE(bi.available, 1) AS available, COALESCE(bi.on_menu, 1) AS on_menu
      FROM items i JOIN categories c ON c.id = i.category_id LEFT JOIN branch_items bi ON bi.item_id = i.id AND bi.branch_id = ?
      WHERE i.active = 1 AND (?::text IS NULL OR i.name LIKE '%' || ?::text || '%' OR i.code = upper(?::text)) ORDER BY c.sort, i.sort, i.id`,
    [bid, a.search || null, a.search || null, a.search || null]));
  });

  server.registerTool('set_item_available', {
    description: 'Mark a menu item available or sold out in a branch. Tablets update instantly.',
    inputSchema: { branch_code: z.string(), item_code: z.string(), available: z.boolean() },
    annotations: { destructiveHint: false },
  }, async (a) => {
    const bid = await branchId(a.branch_code);
    const [it] = await q('SELECT id, name FROM items WHERE code = ? AND active = 1', [a.item_code.toUpperCase()]);
    if (!it) return json({ error: 'Item code not found. Use the menu tool.' });
    await q(`INSERT INTO branch_items (branch_id, item_id, available) VALUES (?, ?, ?)
      ON CONFLICT (branch_id, item_id) DO UPDATE SET available = EXCLUDED.available`, [bid, it.id, a.available ? 1 : 0]);
    await audit(bid, 'MCP_AVAILABILITY', { item: it.name, available: a.available });
    notifyMenu([bid]);
    return json({ ok: true, item: it.name, branch: a.branch_code, available: a.available });
  });

  server.registerTool('set_item_price', {
    description: 'Change a menu item price (rupees). With branch_code: only that branch. Without: the normal price for all branches.',
    inputSchema: { item_code: z.string(), price: z.number().min(0).max(100000), branch_code: z.string().optional() },
  }, async (a) => {
    const [it] = await q('SELECT id, name, price FROM items WHERE code = ? AND active = 1', [a.item_code.toUpperCase()]);
    if (!it) return json({ error: 'Item code not found. Use the menu tool.' });
    const bid = await branchId(a.branch_code);
    if (bid) {
      await q(`INSERT INTO branch_items (branch_id, item_id, price_override) VALUES (?, ?, ?)
        ON CONFLICT (branch_id, item_id) DO UPDATE SET price_override = EXCLUDED.price_override`, [bid, it.id, a.price]);
    } else {
      await q('UPDATE items SET price = ? WHERE id = ?', [a.price, it.id]);
    }
    await audit(bid, 'MCP_PRICE', { item: it.name, old: it.price, new: a.price, branch: a.branch_code || 'ALL' });
    notifyMenu(bid ? [bid] : (await q('SELECT id FROM branches')).map((b) => b.id));
    return json({ ok: true, item: it.name, old_price: it.price, new_price: a.price, branch: a.branch_code || 'ALL' });
  });

  server.registerTool('stock', {
    description: 'Raw material stock (milk, momos, etc.) in a branch. low_only=true shows only items at or below reorder level.',
    inputSchema: { branch_code: z.string(), low_only: z.boolean().optional() },
  }, async (a) => {
    const bid = await branchId(a.branch_code);
    return json(await q(`SELECT g.name, g.unit, s.qty, s.reorder_level, (s.qty <= s.reorder_level) AS low
      FROM branch_stock s JOIN ingredients g ON g.id = s.ingredient_id
      WHERE s.branch_id = ? AND g.active = 1 AND (?::boolean IS NOT TRUE OR s.qty <= s.reorder_level) ORDER BY low DESC, g.name`, [bid, a.low_only || false]));
  });

  server.registerTool('profit_report', {
    description: 'Money in vs money out for a date range: sales minus expenses, expenses by category.',
    inputSchema: { branch_code: z.string().optional(), from: dateArg.optional(), to: dateArg.optional() },
  }, async (a) => {
    const { from, to } = range(a); const bid = await branchId(a.branch_code);
    const [s] = await q(`SELECT COALESCE(SUM(total), 0) AS sales FROM bills WHERE status <> 'CANCELLED'
      AND created_at >= ?::date AND created_at < ?::date + 1 AND (?::int IS NULL OR branch_id = ?::int)`, [from, to, bid, bid]);
    const exp = await q(`SELECT category, SUM(amount) AS amount FROM expenses WHERE day BETWEEN ?::date AND ?::date
      AND (?::int IS NULL OR branch_id = ?::int) GROUP BY category ORDER BY amount DESC`, [from, to, bid, bid]);
    const total = exp.reduce((t, e) => t + Number(e.amount), 0);
    return json({ from, to, sales: s.sales, expenses: total, profit: Number(s.sales) - total, expenses_by_category: exp });
  });

  server.registerTool('recent_activity', {
    description: 'Recent important actions (discounts, cancelled bills, voided items, price changes) with who did them.',
    inputSchema: { branch_code: z.string().optional(), limit: z.number().int().min(1).max(200).optional() },
  }, async (a) => {
    const bid = await branchId(a.branch_code);
    return json(await q(`SELECT a.created_at, br.code AS branch, s.name AS staff, a.action, a.detail FROM audit_logs a
      LEFT JOIN branches br ON br.id = a.branch_id LEFT JOIN staff s ON s.id = a.staff_id
      WHERE (?::int IS NULL OR a.branch_id = ?::int) ORDER BY a.id DESC LIMIT ?`, [bid, bid, a.limit || 30]));
  });

  return server;
}

function mountMcp(app) {
  const ok = (given) => {
    const key = process.env.MCP_KEY || '';
    if (key.length < 16 || !given) return false;
    const a = Buffer.from(String(given)), b = Buffer.from(key);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };
  const handler = async (req, res) => {
    const aurum = req.app.locals.aurum;
    const given = req.params.key || (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
    if (!ok(given) || !aurum) return res.status(404).json({ error: 'Not found' });
    if (req.method !== 'POST') return res.status(405).set('Allow', 'POST').json({ error: 'Method not allowed' });
    // Stateless: a fresh MCP server per request (simple, and fine for a POS)
    const server = buildServer(aurum);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { transport.close(); server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  };
  app.all('/mcp', handler);
  app.all('/mcp/:key', handler);
}

module.exports = { mountMcp, buildServer };
