require('dotenv').config();
const http = require('http');
const { createDb } = require('./db');
const { createApp } = require('./app');
const { createRealtime, routeUpgrades } = require('./realtime');

async function main() {
  if (process.env.NODE_ENV === 'production' && (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32)) {
    console.error('Set JWT_SECRET (at least 32 characters) in production');
    process.exit(1);
  }
  const db = createDb();
  await db.migrate();
  const mainApp = createApp(db);
  const rt = createRealtime(db);
  const port = Number(process.env.PORT) || 4000;

  // Optional: Aurum Cafe POS hosted in the same server (see src/apps/aurum.js)
  let aurum = null;
  if (process.env.AURUM_ENABLED === 'true') {
    aurum = await require('./apps/aurum').loadAurum({ db });
    mainApp.locals.aurum = aurum;
  }

  const handler = (req, res) => (aurum && aurum.isAurumHost(req) ? aurum.app(req, res) : mainApp(req, res));
  const server = http.createServer(handler);
  routeUpgrades(server, [rt, aurum && aurum.hub]);
  server.listen(port, () => console.log(`POS server on http://localhost:${port}  (admin app: /  realtime: /realtime  MCP: /mcp)`));

  let aurumServer;
  if (aurum && process.env.AURUM_PORT) {
    aurumServer = http.createServer(aurum.app);
    routeUpgrades(aurumServer, [aurum.hub]);
    aurumServer.listen(Number(process.env.AURUM_PORT), '0.0.0.0', () =>
      console.log(`Aurum POS on http://localhost:${process.env.AURUM_PORT} (tablets on the same Wi-Fi can use this PC's IP)`));
  }
  if (aurum) console.log(`Aurum POS hosts: ${process.env.AURUM_HOSTS || '(none, use AURUM_PORT)'}`);

  const stop = () => {
    server.close();
    if (aurumServer) aurumServer.close();
    Promise.all([db.close(), aurum && aurum.close()]).then(() => process.exit(0));
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
main().catch((e) => { console.error(e); process.exit(1); });
