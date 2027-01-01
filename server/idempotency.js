// Exactly-once writes. The client sends a random Idempotency-Key with every POST/PUT; offline replays and
// network retries reuse it. The first request claims the key; repeats get the stored response instead of
// running again (so a payment or lesson can never be recorded twice).
const crypto = require('crypto');
const db = require('./db');

// The stored answer can contain a one-time password or a new bank-feed key, so it is encrypted: reading the database doesn't reveal it.
const KEY = crypto.createHash('sha256').update('idempotency|' + process.env.JWT_SECRET).digest();
function seal(body) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const text = Buffer.concat([c.update(JSON.stringify(body ?? {}), 'utf8'), c.final()]);
  return { sealed: Buffer.concat([iv, c.getAuthTag(), text]).toString('base64') };
}
function open(v) {
  if (typeof v?.sealed !== 'string') return v; // stored before answers were encrypted
  const b = Buffer.from(v.sealed, 'base64'), d = crypto.createDecipheriv('aes-256-gcm', KEY, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'));
}

async function idempotency(req, res, next) {
  const key = req.get('Idempotency-Key');
  if (req.method === 'GET' || !key || !req.user) return next();
  if (!/^[\w-]{8,100}$/.test(key)) return res.status(400).json({ error: 'Bad idempotency key' });
  try {
    const claimed = await db.one(
      `INSERT INTO idempotency_keys (user_id, key) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING key`, [req.user.id, key]);
    if (!claimed) {
      const prev = await db.one('SELECT status, body FROM idempotency_keys WHERE user_id = $1 AND key = $2', [req.user.id, key]);
      if (prev?.status) return res.status(prev.status).json(open(prev.body));
      return res.status(409).json({ error: 'This request is already being processed' });
    }
  } catch (e) {
    return next(e);
  }
  const json = res.json.bind(res);
  res.json = (body) => {
    const status = res.statusCode;
    // Only successful results are remembered; a failed request may be retried with the same key.
    const q = status < 400
      ? db.query('UPDATE idempotency_keys SET status = $3, body = $4 WHERE user_id = $1 AND key = $2', [req.user.id, key, status, JSON.stringify(seal(body))])
      : db.query('DELETE FROM idempotency_keys WHERE user_id = $1 AND key = $2', [req.user.id, key]);
    q.catch(() => {});
    return json(body);
  };
  next();
}

module.exports = { idempotency };
