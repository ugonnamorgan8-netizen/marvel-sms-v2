// Phone push notifications (Web Push). Every in-app notification is also pushed to the phones of the people it is for.
// Needs VAPID_PUBLIC_KEY + VAPID_PRIVATE_KEY (+ VAPID_SUBJECT) on the server; without them push is simply off.
const db = require('./db');

// Only real browser push services: the server must never be talked into posting to an arbitrary address (SSRF).
const PUSH_HOSTS = /^(fcm\.googleapis\.com|android\.googleapis\.com|updates\.push\.services\.mozilla\.com|push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]+\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)$/;
const B64URL = /^[A-Za-z0-9_-]+={0,2}$/;

const enabled = () => !!(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);
const publicKey = () => (enabled() ? process.env.VAPID_PUBLIC_KEY : null);

let lib = null;
function wp() {
  if (!lib) {
    lib = require('web-push');
    lib.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:admin@marvel-sms.invalid', process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
  }
  return lib;
}

/** Validate a browser subscription before storing it. Returns the clean fields or throws a message. */
function cleanSubscription(sub) {
  const endpoint = typeof sub?.endpoint === 'string' ? sub.endpoint : '';
  let u;
  try { u = new URL(endpoint); } catch { throw new Error('Invalid push subscription'); }
  if (u.protocol !== 'https:' || !PUSH_HOSTS.test(u.hostname) || endpoint.length > 1000) throw new Error('Unsupported push service');
  const p256dh = sub?.keys?.p256dh, auth = sub?.keys?.auth;
  if (typeof p256dh !== 'string' || typeof auth !== 'string' || !B64URL.test(p256dh) || !B64URL.test(auth) || p256dh.length > 200 || auth.length > 100) {
    throw new Error('Invalid push subscription');
  }
  return { endpoint, p256dh, auth };
}

/** Send one payload to a list of subscriptions; switches off ones the push service says are gone. */
async function sendTo(subs, payload) {
  let sent = 0;
  const body = JSON.stringify(payload);
  for (let i = 0; i < subs.length; i += 20) {
    const chunk = subs.slice(i, i + 20);
    const results = await Promise.allSettled(chunk.map((s) =>
      wp().sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body, { TTL: 86_400, urgency: 'normal', timeout: 8000 })));
    const ok = [], gone = [];
    results.forEach((r, k) => {
      if (r.status === 'fulfilled') { ok.push(chunk[k].id); sent++; }
      else if ([403, 404, 410].includes(r.reason?.statusCode)) gone.push(chunk[k].id);
      else console.error('[push] send failed', r.reason?.statusCode || '', String(r.reason?.message || r.reason).slice(0, 160));
    });
    if (ok.length) await db.query('UPDATE push_subscriptions SET last_ok_at = now() WHERE id = ANY($1)', [ok]);
    if (gone.length) await db.query('UPDATE push_subscriptions SET revoked_at = now() WHERE id = ANY($1)', [gone]);
  }
  return sent;
}

const short = (s, n) => { s = String(s || ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

/** Push notifications created in the last 30 minutes that have not been pushed yet (claimed atomically). */
async function dispatch() {
  if (!enabled()) return { sent: 0 };
  let sent = 0;
  for (let round = 0; round < 5; round++) {
    const batch = await db.many(
      `UPDATE notifications SET pushed_at = now()
        WHERE id IN (SELECT id FROM notifications WHERE pushed_at IS NULL AND created_at > now() - interval '30 minutes'
                      ORDER BY id LIMIT 25 FOR UPDATE SKIP LOCKED)
        RETURNING id, title, body, link, audience, target_role, target_user_id`);
    if (!batch.length) break;
    for (const n of batch) {
      const subs = await db.many(
        `SELECT s.id, s.endpoint, s.p256dh, s.auth FROM push_subscriptions s JOIN users u ON u.id = s.user_id
          WHERE s.revoked_at IS NULL AND u.status = 'active'
            AND ($1 = 'all' OR ($1 = 'user' AND u.id = $2) OR ($1 = 'role' AND u.role = $3))`,
        [n.audience, n.target_user_id, n.target_role]);
      if (subs.length) sent += await sendTo(subs, { title: short(n.title, 80), body: short(n.body, 240), url: n.link || '#/inbox', tag: 'n' + n.id });
    }
  }
  return { sent };
}

// Run after responses, at most one run at a time per server instance, only when this instance created notifications.
let pending = false, running = null;
const markPending = () => { pending = true; };
function kick({ force = false } = {}) {
  if (!enabled() || running || (!force && !pending)) return running;
  pending = false;
  const run = dispatch()
    .catch((e) => { console.error('[push] dispatch failed', e.message); return { sent: 0 }; })
    .then((r) => { running = null; if (pending) kick(); return r; });
  running = run;
  return run;
}
/** Express hook: after each API response, push anything that was just created (kept alive on Vercel via waitUntil). */
function afterResponse(_req, res, next) {
  res.on('finish', () => {
    const p = kick();
    if (p && process.env.VERCEL) { try { require('@vercel/functions').waitUntil(p); } catch { /* not on Vercel */ } }
  });
  next();
}

module.exports = { enabled, publicKey, cleanSubscription, sendTo, dispatch, kick, markPending, afterResponse };
