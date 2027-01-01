// Rate limiting that works on serverless hosts.
// A normal server keeps counters in memory. On Vercel each request can land on a different instance, so memory
// counters would let an attacker spread a brute-force attack across instances. There, counters live in Postgres.
//   RATE_LIMIT_STORE=postgres  → force the database store (automatic on Vercel)
//   RATE_LIMIT_STORE=memory    → force memory
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const db = require('./db');

const usePg = process.env.RATE_LIMIT_STORE ? process.env.RATE_LIMIT_STORE === 'postgres' : !!process.env.VERCEL;

class PgStore {
  constructor(prefix) { this.prefix = prefix + ':'; this.localKeys = false; }
  init(options) { this.windowMs = options.windowMs; }
  async increment(key) {
    const r = await db.one(
      `INSERT INTO rate_limits (key, hits, reset_at) VALUES ($1, 1, now() + make_interval(secs => $2))
       ON CONFLICT (key) DO UPDATE SET
         hits     = CASE WHEN rate_limits.reset_at <= now() THEN 1 ELSE rate_limits.hits + 1 END,
         reset_at = CASE WHEN rate_limits.reset_at <= now() THEN now() + make_interval(secs => $2) ELSE rate_limits.reset_at END
       RETURNING hits, reset_at`, [this.prefix + key, this.windowMs / 1000]);
    return { totalHits: r.hits, resetTime: new Date(r.reset_at) };
  }
  async decrement(key) { await db.query(`UPDATE rate_limits SET hits = GREATEST(hits - 1, 0) WHERE key = $1`, [this.prefix + key]); }
  async resetKey(key) { await db.query(`DELETE FROM rate_limits WHERE key = $1`, [this.prefix + key]); }
}

/** A store for one limiter (undefined = express-rate-limit's default memory store). */
const store = (prefix) => (usePg ? new PgStore(prefix) : undefined);

/** Rate-limit key for an address (IPv6 addresses are grouped by /56, so one device can't rotate through its range). */
const ipKey = (req) => ipKeyGenerator(req.ip || '');
/** Signed-in users are counted per person: many phones on Nigerian mobile networks share one public address. */
const userOrIpKey = (req) => (req.user ? 'u' + req.user.id : 'ip:' + ipKey(req));

/** Wrong "current password" answers: a borrowed, signed-in phone must not allow endless guessing. Correct ones don't count. */
const passwordCheckLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 10, skipSuccessfulRequests: true, standardHeaders: true, legacyHeaders: false, store: store('pwcheck'), keyGenerator: userOrIpKey,
  message: { error: 'Too many wrong passwords. Try again in 15 minutes.' } });

module.exports = { passwordCheckLimiter, rateLimit, store, usePg, ipKey, userOrIpKey };
