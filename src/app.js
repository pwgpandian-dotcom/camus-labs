const express = require('express');
const path = require('path');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const { rateLimit } = require('express-rate-limit');
const { HttpError } = require('./errors');
const { authenticate } = require('./middleware/auth');
const { audit } = require('./middleware/audit');
const { uploadDir } = require('./routes/files');

function createApp(db) {
  const app = express();
  app.set('trust proxy', Number(process.env.TRUST_PROXY ?? 1)); // behind Render/Railway/Nginx
  app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  const origins = (process.env.CORS_ORIGINS || '*').split(',').map(s => s.trim());
  app.use(cors({ origin: origins.includes('*') ? true : origins }));
  app.use(express.json({ limit: '1mb' }));
  if (process.env.NODE_ENV !== 'test') app.use(morgan('dev'));

  const testing = process.env.NODE_ENV === 'test';
  // Stop password guessing: 10 login tries per minute per IP
  const loginLimit = rateLimit({ windowMs: 60_000, limit: testing ? 1000 : Number(process.env.LOGIN_RATE_LIMIT) || 10, standardHeaders: 'draft-7', legacyHeaders: false,
    message: { error: 'Too many attempts. Try again in a minute.' } });
  const apiLimit = rateLimit({ windowMs: 60_000, limit: Number(process.env.API_RATE_LIMIT) || 600, standardHeaders: 'draft-7', legacyHeaders: false,
    message: { error: 'Too many requests' } });

  app.get('/health', async (_req, res) => {
    await db.query('SELECT 1');
    res.json({ ok: true, db: 'up', time: new Date().toISOString() });
  });

  // Desktop / browser admin app and uploaded files
  app.use('/files', express.static(uploadDir(), { maxAge: '7d', fallthrough: false }));
  app.use('/', express.static(path.join(__dirname, '..', 'public')));

  app.use('/api/auth', loginLimit, require('./routes/auth')(db));
  // MCP connector for Claude (see src/mcp.js). Off unless MCP_KEY is set.
  app.use('/mcp', apiLimit);
  require('./mcp').mountMcp(app);

  const api = express.Router();
  api.use(apiLimit);
  api.use(authenticate(db));
  api.use(audit(db));
  api.use(require('./routes/admin')(db));
  api.use(require('./routes/catalog')(db));
  api.use(require('./routes/files')(db));
  api.use(require('./routes/customers')(db));
  api.use(require('./routes/orders')(db));
  api.use(require('./routes/reports')(db));
  app.use('/api', api);

  app.use((_req, _res, next) => next(new HttpError(404, 'Route not found')));
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON body' });
    if (err.code === '22P02') return res.status(400).json({ error: 'Invalid id or value' }); // postgres bad input
    const status = err.status || err.statusCode || 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 ? 'Internal server error' : err.message, details: err.details });
  });
  return app;
}

module.exports = { createApp };
