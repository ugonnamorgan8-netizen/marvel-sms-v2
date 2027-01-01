// The Express app, shared by both ways of running it:
//   server/index.js — a normal long-running server (local, Render, any VPS)
//   api/index.js    — a Vercel serverless function
require('dotenv').config();
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const compression = require('compression');
const cookieParser = require('cookie-parser');

const db = require('./db');
const { loadUser, requireAuth } = require('./auth');
const { getSettings, notify } = require('./services');
const push = require('./push');
const { HttpError } = require('./util');
const jobs = require('./jobs');
const { rateLimit, store, userOrIpKey } = require('./ratelimit');
const { idempotency } = require('./idempotency');

const app = express();
const PROD = process.env.NODE_ENV === 'production';
// Number of reverse proxies in front of the app (Render: 1). Never trust client-supplied X-Forwarded-For locally.
app.set('trust proxy', process.env.TRUST_PROXY !== undefined ? Number(process.env.TRUST_PROXY) : PROD ? 1 : false);
app.disable('x-powered-by');

// Phones reach the app through our Cloudflare address (edge/_worker.js). It passes on each visitor's real internet address,
// trusted only with the shared EDGE_KEY; without this every visitor would look like the same Cloudflare server.
const EDGE_KEY = process.env.EDGE_KEY || '';
app.use((req, _res, next) => {
  const given = Buffer.from(req.get('X-Edge-Key') || ''), want = Buffer.from(EDGE_KEY), ip = req.get('X-Edge-Ip') || '';
  if (EDGE_KEY && given.length === want.length && require('crypto').timingSafeEqual(given, want) && require('net').isIP(ip)) Object.defineProperty(req, 'ip', { value: ip });
  next();
});

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:', 'blob:'],
      connectSrc: ["'self'"],
      frameSrc: ["'self'"],
      objectSrc: ["'self'"],
      upgradeInsecureRequests: PROD ? [] : null,
    },
  },
  crossOriginEmbedderPolicy: false,
  strictTransportSecurity: PROD ? { maxAge: 31536000, includeSubDomains: true } : false,
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
}));
app.use((_req, res, next) => {
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=(self), payment=(), usb=(), interest-cohort=()');
  next();
});
app.use(compression());
app.use(express.json({ limit: '5mb' }));
app.use(cookieParser());

// Tell the developer (in-app + phone) when the server fails, at most once an hour so a bad spell isn't a flood.
let lastAlert = 0;
function alertDeveloper(req, err) {
  if (Date.now() - lastAlert < 10 * 60_000) return;
  lastAlert = Date.now();
  db.one(`SELECT 1 FROM notifications WHERE title = 'Server error' AND created_at > now() - interval '1 hour'`)
    .then((recent) => recent ? null : notify({ role: 'developer' }, { title: 'Server error', body: `${req.method} ${req.originalUrl.split('?')[0].slice(0, 80)} failed: ${String(err.message).slice(0, 140)}. See System → Errors.`, kind: 'alert', link: '#/system' }))
    .then(() => push.kick({ force: true }))
    .catch(() => {});
}

// ── API ──
const api = express.Router();
api.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  // CSRF defence: state-changing requests must come from our own JS (custom header can't be sent cross-site without CORS).
  // The bank-feed webhook is called by the office phone / Gmail script (not a browser) and is authenticated by its own secret key.
  if (req.method === 'POST' && req.path === '/bank-feed/ingest') return next();
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.get('X-Requested-With') !== 'marvel') {
    return next(new HttpError(403, 'Bad request origin'));
  }
  next();
});
// A request with no (or an odd) body is an empty form, not a crash. The bank feed reads its own text bodies.
api.use((req, _res, next) => {
  if (req.path !== '/bank-feed/ingest' && (req.body === null || typeof req.body !== 'object')) req.body = {};
  next();
});
api.use(push.afterResponse); // push new notifications to phones after each response
const pdfkit = require('./pdfkit');
api.use((req, _res, next) => (pdfkit.PDF_PATH.test(req.path) ? pdfkit.load().then(() => next(), next) : next())); // PDF library, only where needed
api.use(loadUser);
// Global ceiling for the API (generous for real use, stops scraping and brute force). Counted per signed-in
// person, or per address when signed out, so students sharing a mobile network's address don't block each other.
api.use(rateLimit({ windowMs: 5 * 60_000, limit: 1500, standardHeaders: true, legacyHeaders: false, store: store('api'), keyGenerator: userOrIpKey,
  message: { error: 'Too many requests. Please slow down.' } }));
api.get('/health', async (_req, res) => {
  try {
    await db.one('SELECT 1');
    res.json({ ok: true });
  } catch {
    res.status(503).json({ ok: false });
  }
});
// Daily housekeeping trigger for serverless hosts (Vercel Cron sends "Authorization: Bearer $CRON_SECRET").
api.get('/cron/daily', async (req, res, next) => {
  try {
    const secret = process.env.CRON_SECRET;
    const given = req.get('Authorization') || '';
    const a = Buffer.from(given), b = Buffer.from(`Bearer ${secret}`);
    if (!secret || a.length !== b.length || !require('crypto').timingSafeEqual(a, b)) return next(new HttpError(401, 'Unauthorized'));
    await jobs.maybeRunDaily();
    res.json({ ok: true });
  } catch (e) { next(e); }
});
// Called every 5 minutes by the GitHub Actions workflow .github/workflows/spot-checks.yml, so attendance spot checks
// go out on time even when nobody has the app open. No secret is needed: it only sends checks that are already due,
// each exactly once, at most once a minute per server, and it returns no information.
api.get('/cron/tick', async (_req, res, next) => {
  try { await require('./routes/attendance').tick(); res.json({ ok: true }); } catch (e) { next(e); }
});
api.use('/auth', require('./routes/auth').router);
api.use(require('./routes/public').pub);
api.use(require('./routes/extenrol').pub);
api.use(require('./routes/bankfeed').pub); // money keeps arriving during maintenance too

// Maintenance mode: everyone except the developer is locked out.
api.use(async (req, _res, next) => {
  try {
    const s = await getSettings();
    if (s.maintenance?.on && req.user?.role !== 'developer') return next(new HttpError(503, s.maintenance.message));
    next();
  } catch (e) {
    next(e);
  }
});
api.use(requireAuth);
// Test staff accounts (for seeing what each dashboard looks like) can look but never change real records.
// Their own notifications, phone push and profile still work. The test student account is not limited:
// its records are flagged as test and never count in totals, reports or Oversight.
const TEST_ALLOWED = /^\/(push\/|notifications\/read$|profile$|assistant\/)/;
api.use((req, _res, next) => {
  if (req.user?.is_test && req.user.role !== 'student' && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !TEST_ALLOWED.test(req.path)) {
    return next(new HttpError(403, "This is a test account. It can look around but can't change anything."));
  }
  next();
});
api.use(idempotency);
api.use((req, _res, next) => {
  if (!process.env.VERCEL) jobs.maybeRunDaily(); // fire-and-forget; runs at most once per day (Vercel uses Cron instead)
  next();
});
api.use(require('./routes/push').router);
api.use(require('./routes/attendance').tickMiddleware); // sends due attendance spot checks (at most once a minute)
api.use(require('./routes/attendance').router);
api.use(require('./routes/people').router);
api.use(require('./routes/finance').router);
api.use(require('./routes/training').router);
api.use(require('./routes/academy').router);
api.use(require('./routes/feedback').router);
api.use(require('./routes/insights').router);
api.use(require('./routes/accounts').router);
api.use(require('./routes/devtools').router);
api.use(require('./routes/assistant').router);
api.use(require('./routes/extenrol').router);
api.use(require('./routes/public').router);
api.use(require('./routes/bankfeed').router);
api.use((req, _res, next) => next(new HttpError(404, 'Not found')));

app.use('/api', api);

// ── Static PWA ──
const pub = path.join(__dirname, '..', 'public');
app.use(express.static(pub, {
  index: false,
  setHeaders(res, file) {
    // App code isn't fingerprinted, so browsers must revalidate it (cheap 304s) or deploys reach users late.
    if (/(sw\.js|\.html|\.webmanifest|\.js|\.css)$/.test(file)) res.setHeader('Cache-Control', 'no-cache');
    else res.setHeader('Cache-Control', 'public, max-age=3600');
  },
}));
app.get(/^\/(?!api\/).*/, (_req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(pub, 'index.html'));
});

// ── Errors ──
app.use((err, req, res, _next) => {
  let status = err.status || err.statusCode || 500;
  let message = err.message || 'Something went wrong';
  if (err.type === 'entity.too.large') (status = 413), (message = 'Upload too large');
  if (err.code === '23505') (status = 409), (message = 'That record already exists');
  if (err.code === 'P0001') status = 400; // raised by our database guard triggers
  if (err.code === '22003' || err.code === '22P02') (status = 400), (message = 'Invalid value in the request'); // number out of range / malformed
  // Malformed text, impossible dates, and references to records that don't exist are the sender's mistake, not a server failure.
  if (['22021', '22P05', '22007', '22008', '23514'].includes(err.code)) (status = 400), (message = 'Invalid value in the request');
  if (err.code === '23503') (status = 400), (message = 'Something you selected no longer exists. Refresh and try again.');
  if (status >= 500) {
    console.error(`[${req.method} ${req.originalUrl}]`, err);
    db.query('INSERT INTO error_log (method, path, message, stack, user_id) VALUES ($1,$2,$3,$4,$5)',
      [req.method, req.originalUrl.slice(0, 300), String(err.message).slice(0, 1000), String(err.stack || '').slice(0, 4000), req.user?.id || null]).catch(() => {});
    alertDeveloper(req, err);
    if (PROD) message = 'Something went wrong. The developer has been notified.';
  }
  if (res.headersSent) return res.end();
  res.status(status).json({ error: message });
});

module.exports = app;
