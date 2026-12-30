const crypto = require('crypto');
const db = require('./db');
const { ipOf } = require('./util');

const GENESIS = '0'.repeat(64);

// jsonb does not preserve key order, so hash a canonical (sorted-key) form.
function canon(v) {
  if (Array.isArray(v)) return v.map(canon);
  if (v && typeof v === 'object') {
    return Object.keys(v).sort().reduce((o, k) => ((o[k] = canon(v[k])), o), {});
  }
  return v;
}
// With AUDIT_SECRET set, entries are sealed with HMAC-SHA256: someone with database access but
// without the server secret cannot forge a valid chain. Older entries keep plain SHA-256.
const SECRET = process.env.AUDIT_SECRET || '';
const ALG = SECRET ? 'hmac' : 'sha256';
function digest(prev, e, alg = ALG) {
  const body = JSON.stringify(canon([prev, e.at, e.actor_id, e.action, e.entity, e.entity_id, e.details]));
  const h = alg === 'hmac' ? crypto.createHmac('sha256', SECRET) : crypto.createHash('sha256');
  return h.update(body).digest('hex');
}
/** ISO time a request was originally made offline (sent by the client outbox), if plausible. */
function offlineAt(req) {
  const v = req?.headers?.['x-offline-queued-at'];
  if (!v) return null;
  const t = Date.parse(v);
  if (!Number.isFinite(t) || t > Date.now() + 5 * 60_000 || t < Date.now() - 30 * 86400_000) return null;
  return new Date(t).toISOString();
}

/**
 * Append a tamper-evident entry. Each row stores the hash of the previous row, so
 * editing or removing any historical row (even directly in the database) breaks the chain.
 * Pass `client` to write inside an existing transaction.
 */
async function log(req, action, entity, entityId, details = {}, client = null) {
  const run = async (c) => {
    await c.query('SELECT pg_advisory_xact_lock(424242)');
    const last = await c.one('SELECT hash FROM audit_log ORDER BY id DESC LIMIT 1');
    const prev = last ? last.hash : GENESIS;
    const at = new Date().toISOString();
    const u = req?.user;
    const e = {
      at,
      actor_id: u?.id ?? null,
      action,
      entity: entity ?? null,
      entity_id: entityId == null ? null : String(entityId),
      details: details || {},
    };
    const off = offlineAt(req);
    if (off) e.details = { ...e.details, offline_queued_at: off };
    // Done for the person by the in-app assistant, after they tapped "Do it".
    if (req?.headers?.['x-marvel-assistant'] === '1') e.details = { ...e.details, via: 'assistant' };
    const hash = digest(prev, e);
    await c.query(
      `INSERT INTO audit_log (at, actor_id, actor_role, actor_name, action, entity, entity_id, details, ip, user_agent, prev_hash, hash, alg)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [at, e.actor_id, u?.role ?? 'system', u?.full_name ?? 'System', action, e.entity, e.entity_id,
       e.details, req ? ipOf(req) : null, req ? String(req.headers['user-agent'] || '').slice(0, 300) : null, prev, hash, ALG]
    );
  };
  if (client) return run(client);
  return db.tx(run);
}

/** Recompute the whole chain. Returns { ok, checked, brokenAt }. */
async function verify() {
  const rows = await db.many(
    `SELECT id, to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at,
            actor_id, action, entity, entity_id, details, prev_hash, hash, alg
       FROM audit_log ORDER BY id`
  );
  let prev = GENESIS, sealed = false;
  for (const r of rows) {
    if (r.alg === 'hmac' && !SECRET) return { ok: false, checked: rows.length, brokenAt: r.id, reason: 'AUDIT_SECRET is not configured on this server' };
    // Once the chain is HMAC-sealed, a plain-hash entry can only have been forged.
    if (r.prev_hash !== prev || (sealed && r.alg !== 'hmac') || digest(prev, r, r.alg) !== r.hash) {
      return { ok: false, checked: rows.length, brokenAt: r.id };
    }
    if (r.alg === 'hmac') sealed = true;
    prev = r.hash;
  }
  return { ok: true, checked: rows.length, brokenAt: null, sealed };
}

module.exports = { log, verify, offlineAt };
