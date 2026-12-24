// Phone push notifications: each signed-in person can turn them on for their own devices.
const router = require('express').Router();
const db = require('../db');
const push = require('../push');
const { rateLimit, store, userOrIpKey } = require('../ratelimit');
const { h, bad, HttpError } = require('../util');

router.get('/push/key', h(async (_req, res) => {
  res.json({ enabled: push.enabled(), key: push.publicKey() });
}));

router.post('/push/subscribe', h(async (req, res) => {
  if (!push.enabled()) throw new HttpError(503, 'Phone notifications are not set up on the server yet');
  let sub;
  try { sub = push.cleanSubscription(req.body?.subscription); } catch (e) { throw bad(e.message); }
  // A phone belongs to whoever is signed in on it now: re-point an existing subscription to this person.
  await db.query(
    `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, user_agent) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth,
       user_agent = EXCLUDED.user_agent, revoked_at = NULL, created_at = now()`,
    [req.user.id, sub.endpoint, sub.p256dh, sub.auth, String(req.headers['user-agent'] || '').slice(0, 300)]);
  res.json({ ok: true });
}));

router.post('/push/unsubscribe', h(async (req, res) => {
  const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint.slice(0, 1000) : '';
  if (endpoint) await db.query('UPDATE push_subscriptions SET revoked_at = now() WHERE endpoint = $1 AND user_id = $2 AND revoked_at IS NULL', [endpoint, req.user.id]);
  res.json({ ok: true });
}));

const testLimiter = rateLimit({ windowMs: 10 * 60_000, limit: 5, standardHeaders: true, legacyHeaders: false, store: store('pushtest'), keyGenerator: userOrIpKey,
  message: { error: 'Too many test notifications. Try again in a few minutes.' } });
router.post('/push/test', testLimiter, h(async (req, res) => {
  if (!push.enabled()) throw new HttpError(503, 'Phone notifications are not set up on the server yet');
  const subs = await db.many('SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = $1 AND revoked_at IS NULL', [req.user.id]);
  if (!subs.length) throw bad('Phone notifications are not turned on for any of your devices');
  const sent = await push.sendTo(subs, { title: 'Notifications are on', body: 'This is how school updates will reach your phone.', url: '#/inbox', tag: 'test' });
  if (!sent) throw bad('The test could not be delivered. Turn notifications off and on again on this device.');
  res.json({ ok: true, sent });
}));

module.exports = { router };
