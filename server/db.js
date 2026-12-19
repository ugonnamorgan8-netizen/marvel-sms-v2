const { Pool, types } = require('pg');

// numeric → JS number (amounts are < 1e12, safe), bigint counts → number, date → 'YYYY-MM-DD' string
types.setTypeParser(1700, (v) => (v === null ? null : parseFloat(v)));
types.setTypeParser(20, (v) => (v === null ? null : parseInt(v, 10)));
types.setTypeParser(1082, (v) => v);

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is not set. Copy .env.example to .env and add your Neon connection string.');
  process.exit(1);
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: true },
  max: 5,
  idleTimeoutMillis: process.env.VERCEL ? 5_000 : 60_000, // serverless instances freeze between requests
  connectionTimeoutMillis: 15_000, // Neon may need a moment to wake from scale-to-zero
});
pool.on('error', (e) => console.error('[db] idle client error', e.message));
// A connection dropped while checked out (network blip, Neon restart) must not crash the server:
// log it; the query in flight fails normally and the broken client is discarded on release.
pool.on('connect', (c) => c.on('error', (e) => console.error('[db] connection error', e.message)));

const TZ = process.env.APP_TIMEZONE || 'Africa/Lagos';

async function query(text, params) {
  return pool.query(text, params);
}
async function one(text, params) {
  const r = await pool.query(text, params);
  return r.rows[0] || null;
}
async function many(text, params) {
  const r = await pool.query(text, params);
  return r.rows;
}

/** Run fn(client) inside a transaction. client has the same one/many/query helpers. */
async function tx(fn) {
  const c = await pool.connect();
  let broken = false;
  const wrap = {
    query: (t, p) => c.query(t, p),
    one: async (t, p) => (await c.query(t, p)).rows[0] || null,
    many: async (t, p) => (await c.query(t, p)).rows,
  };
  try {
    await c.query('BEGIN');
    const out = await fn(wrap);
    await c.query('COMMIT');
    return out;
  } catch (e) {
    broken = /^E[A-Z]+$/.test(e.code || '') || /Connection terminated/i.test(e.message || ''); // network failure, not SQL/app error
    if (!broken) await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release(broken || undefined);
  }
}

module.exports = { pool, query, one, many, tx, TZ };
