// Realtime (like Supabase Realtime): live updates over WebSocket.
// Connect:  ws(s)://SERVER/realtime?token=<JWT>   or   ?api_key=<key>
// You receive JSON messages: { type: "order.created" | "order.updated" | "stock.changed", outlet_id, data, at }
// Outlet staff only get their own outlet's events; head office gets every outlet.
const { WebSocketServer } = require('ws');
const { bus } = require('./events');
const { authFromCredentials } = require('./middleware/auth');

function createRealtime(db) {
  const wss = new WebSocketServer({ noServer: true });

  const handleUpgrade = async (req, socket, head) => {
    const url = new URL(req.url, 'http://x');
    try {
      const auth = await authFromCredentials(db, { token: url.searchParams.get('token'), apiKey: url.searchParams.get('api_key') });
      wss.handleUpgrade(req, socket, head, (ws) => {
        ws.auth = auth;
        ws.isAlive = true;
        ws.on('pong', () => { ws.isAlive = true; });
        ws.send(JSON.stringify({ type: 'hello', store_id: auth.storeId, outlet_id: auth.outletId }));
      });
    } catch {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
    }
  };

  const onEvent = (ev) => {
    const msg = JSON.stringify(ev);
    for (const ws of wss.clients) {
      if (ws.readyState !== 1 || ws.auth.storeId !== ev.store_id) continue;
      if (ws.auth.outletId && ev.outlet_id && ws.auth.outletId !== ev.outlet_id) continue;
      ws.send(msg);
    }
  };
  bus.on('event', onEvent);

  // Drop dead connections (e.g. outlet internet went off) every 30s
  const timer = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) { ws.terminate(); continue; }
      ws.isAlive = false;
      ws.ping();
    }
  }, 30000);
  timer.unref();

  return { path: '/realtime', handleUpgrade, close: () => { bus.off('event', onEvent); clearInterval(timer); wss.close(); } };
}

// Route WebSocket upgrades by path to the right handler. handlers: [{ path, handleUpgrade }]
function routeUpgrades(server, handlers) {
  server.on('upgrade', (req, socket, head) => {
    const p = new URL(req.url, 'http://x').pathname;
    const h = handlers.find(x => x && x.path === p);
    if (!h) return socket.destroy();
    h.handleUpgrade(req, socket, head);
  });
}

function attachRealtime(server, db) {
  const rt = createRealtime(db);
  routeUpgrades(server, [rt]);
  return rt;
}

module.exports = { createRealtime, routeUpgrades, attachRealtime };
