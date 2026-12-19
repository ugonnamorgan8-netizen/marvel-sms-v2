// Exactly-once writes. The client sends a random Idempotency-Key with every POST/PUT; offline replays and
// network retries reuse it. The first request claims the key; repeats get the stored response instead of
// running again (so a payment or lesson can never be recorded twice).
const db = require('./db');

async function idempotency(req, res, next) {
  const key = req.get('Idempotency-Key');
  if (req.method === 'GET' || !key || !req.user) return next();
  if (!/^[\w-]{8,100}$/.test(key)) return res.status(400).json({ error: 'Bad idempotency key' });
  try {
    const claimed = await db.one(
      `INSERT INTO idempotency_keys (user_id, key) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING key`, [req.user.id, key]);
    if (!claimed) {
      const prev = await db.one('SELECT status, body FROM idempotency_keys WHERE user_id = $1 AND key = $2', [req.user.id, key]);
      if (prev?.status) return res.status(prev.status).json(prev.body);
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
      ? db.query('UPDATE idempotency_keys SET status = $3, body = $4 WHERE user_id = $1 AND key = $2', [req.user.id, key, status, JSON.stringify(body ?? {})])
      : db.query('DELETE FROM idempotency_keys WHERE user_id = $1 AND key = $2', [req.user.id, key]);
    q.catch(() => {});
    return json(body);
  };
  next();
}

module.exports = { idempotency };
