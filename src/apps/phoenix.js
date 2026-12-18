// A tiny realtime hub that speaks the same WebSocket protocol as Supabase Realtime
// (Phoenix channels: phx_join, heartbeat, broadcast). Aurum's tablets already talk this
// protocol, so they keep working with zero code changes, but now without Supabase.
const { WebSocketServer } = require('ws');

function createPhoenixHub({ key }) {
  const wss = new WebSocketServer({ noServer: true });
  const send = (ws, msg) => { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); };

  wss.on('connection', (ws) => {
    ws.topics = new Set();
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('message', (raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      const reply = (status = 'ok') => send(ws, { topic: m.topic, event: 'phx_reply', payload: { status, response: {} }, ref: m.ref });
      if (m.event === 'heartbeat') return reply();
      if (m.event === 'phx_join' && typeof m.topic === 'string') { ws.topics.add(m.topic); return reply(); }
      if (m.event === 'phx_leave') { ws.topics.delete(m.topic); return reply(); }
      // Clients are listeners only. Broadcasts come from the server (see broadcast below).
    });
  });

  const timer = setInterval(() => {
    for (const ws of wss.clients) { if (!ws.isAlive) { ws.terminate(); continue; } ws.isAlive = false; ws.ping(); }
  }, 30000);
  timer.unref();

  return {
    path: '/realtime/v1/websocket',
    handleUpgrade(req, socket, head) {
      const url = new URL(req.url, 'http://x');
      if (!key || url.searchParams.get('apikey') !== key) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); return socket.destroy(); }
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
    },
    // messages: [{ topic, event, payload }]  (same shape as Supabase's /realtime/v1/api/broadcast)
    broadcast(messages) {
      for (const msg of messages || []) {
        const topic = 'realtime:' + msg.topic;
        const out = { topic, event: 'broadcast', payload: { type: 'broadcast', event: msg.event, payload: msg.payload }, ref: null };
        for (const ws of wss.clients) if (ws.topics.has(topic)) send(ws, out);
      }
    },
    clients: () => wss.clients.size,
    close() { clearInterval(timer); wss.close(); },
  };
}

module.exports = { createPhoenixHub };
