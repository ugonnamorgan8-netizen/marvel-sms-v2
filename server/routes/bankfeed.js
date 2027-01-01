// Bank feed: the school's own bank credit alerts arrive here and confirm payments automatically.
//   pub    — POST /bank-feed/ingest (no sign-in; secret feed token; used by the SMS forwarder / Gmail script)
//   router — staff screens: list, assign, ignore, import, parser test, setup (CEO)
const express = require('express');
const crypto = require('crypto');
const { rateLimit, store } = require('../ratelimit');
const pub = express.Router();
const router = express.Router();
const db = require('../db');
const audit = require('../audit');
const bf = require('../bankfeed');
const { requirePerm, can } = require('../auth');
const { getSettings, setSetting, notify } = require('../services');
const { h, str, id, oneOf, bad, forbidden, notFound, ipOf, HttpError } = require('../util');

const ngn = (n) => '₦' + Number(n || 0).toLocaleString('en-NG');
const ingestLimiter = rateLimit({ windowMs: 10 * 60_000, limit: 120, standardHeaders: true, legacyHeaders: false, store: store('feed'), message: { error: 'Too many alerts' } });
const bodyParsers = [express.urlencoded({ extended: false, limit: '200kb' }), express.text({ type: ['text/*'], limit: '200kb' })];

const pick = (o, keys) => { for (const k of keys) if (o && o[k] != null && String(o[k]).trim()) return String(o[k]); return null; };
const TEXT_KEYS = ['text', 'message', 'body', 'content', 'msg', 'sms', 'html', 'plain'];
const FROM_KEYS = ['from', 'sender', 'phone', 'address', 'originator', 'email'];

// ───────────── Public ingest (the phone / Gmail script calls this) ─────────────
pub.post('/bank-feed/ingest', ingestLimiter, ...bodyParsers, h(async (req, res) => {
  const s = await getSettings();
  const auth = req.get('Authorization') || '';
  const token = (auth.startsWith('Bearer ') ? auth.slice(7) : null) || req.get('X-Feed-Token') || (typeof req.query.token === 'string' ? req.query.token : null);
  if (!bf.tokenOk(token, s)) throw new HttpError(401, 'Invalid feed token');
  if (!s.bank_feed.enabled) throw new HttpError(503, 'Bank feed is switched off');
  const b = typeof req.body === 'string' ? { text: req.body } : (req.body || {});
  const items = (Array.isArray(b.messages) ? b.messages.slice(0, 50) : [b]).map((m) => (typeof m === 'string' ? { text: m } : m));
  const source = b.source === 'email' ? 'email' : 'sms';
  const ip = ipOf(req);
  const results = [];
  for (const m of items) {
    const text = pick(m, TEXT_KEYS);
    if (!text) { results.push({ status: 'empty' }); continue; }
    const sender = (pick(m, FROM_KEYS) || pick(b, FROM_KEYS) || '').slice(0, 160);
    if (!bf.senderAllowed(sender, s)) { results.push({ status: 'sender_not_allowed' }); continue; }
    const raw = (/<[a-z][^>]*>/i.test(text) ? bf.normalize(text) : text).slice(0, 20000); // keep emails readable
    const parsed = bf.parseAlert(raw);
    results.push(await bf.ingest(parsed, { source: m.source === 'email' ? 'email' : source, sender, ip, raw }));
  }
  res.json(items.length === 1 && !Array.isArray(b.messages) ? results[0] : { results });
}));

// ───────────── Staff ─────────────
router.get('/bank-feed', requirePerm('payments.view'), h(async (req, res) => {
  const status = req.query.status ? oneOf(req.query.status, 'Status', ['matched', 'unmatched', 'ignored', 'duplicate', 'rejected']) : null;
  const rows = await db.many(
    `SELECT a.id, a.source, a.sender, a.direction, a.amount, a.narration, a.reference, a.payer, a.account_hint, a.txn_at, a.student_code,
            a.status, a.note, a.received_at, a.payment_id, a.student_id, u.full_name AS student_name, p.receipt_no, hb.full_name AS handled_by_name
       FROM bank_alerts a LEFT JOIN users u ON u.id = a.student_id LEFT JOIN payments p ON p.id = a.payment_id LEFT JOIN users hb ON hb.id = a.handled_by
      WHERE ($1::text IS NULL OR a.status = $1) ORDER BY a.received_at DESC LIMIT 200`, [status]);
  const s = await getSettings();
  const stats = await db.one(
    `SELECT count(*) FILTER (WHERE status='unmatched') AS unmatched, coalesce(sum(amount) FILTER (WHERE status='unmatched'),0) AS unmatched_amount,
            count(*) FILTER (WHERE status='matched' AND received_at > now() - interval '7 days') AS matched_week,
            coalesce(sum(amount) FILTER (WHERE status='matched' AND received_at > now() - interval '7 days'),0) AS matched_week_amount,
            max(received_at) FILTER (WHERE source <> 'statement') AS last_alert_at
       FROM bank_alerts`);
  res.json({ rows, stats, feed: { enabled: !!s.bank_feed.enabled, auto_confirm: s.bank_feed.auto_confirm !== false } });
}));

router.get('/bank-feed/:id', requirePerm('payments.view'), h(async (req, res) => {
  const a = await db.one(`SELECT a.*, u.full_name AS student_name FROM bank_alerts a LEFT JOIN users u ON u.id=a.student_id WHERE a.id=$1`, [id(req.params.id)]);
  if (!a) throw notFound('Alert');
  delete a.fingerprint; delete a.ip;
  // Likely students: a pending transfer for the same amount, or a name that matches the payer.
  const words = String(a.payer || '').toUpperCase().split(/[^A-Z]+/).filter((w) => w.length > 2).slice(0, 4);
  a.suggestions = a.status !== 'unmatched' ? [] : await db.many(
    `SELECT u.id, u.full_name, sp.student_code, b.balance,
            EXISTS (SELECT 1 FROM payments p WHERE p.student_id=u.id AND p.status='pending' AND p.method='transfer' AND p.amount=$1) AS has_pending
       FROM users u JOIN student_profiles sp ON sp.user_id=u.id LEFT JOIN student_balances b ON b.student_id=u.id
      WHERE u.role='student' AND (EXISTS (SELECT 1 FROM payments p WHERE p.student_id=u.id AND p.status='pending' AND p.method='transfer' AND p.amount=$1)
            OR (cardinality($2::text[]) > 0 AND upper(u.full_name) LIKE ANY (SELECT '%' || w || '%' FROM unnest($2::text[]) w)))
      ORDER BY has_pending DESC, u.full_name LIMIT 8`, [a.amount || 0, words]);
  res.json(a);
}));

/** Assign an unmatched credit to a student (confirms it, using the bank alert as proof). */
router.post('/bank-feed/:id/assign', requirePerm('payments.confirm'), h(async (req, res) => {
  const alertId = id(req.params.id);
  const studentId = id(req.body.student_id, 'Student');
  const st = await db.one(`SELECT u.full_name, sp.student_code FROM users u JOIN student_profiles sp ON sp.user_id=u.id WHERE u.id=$1 AND u.role='student'`, [studentId]);
  if (!st) throw notFound('Student');
  const a = await db.one(`SELECT * FROM bank_alerts WHERE id=$1`, [alertId]);
  if (!a) throw notFound('Alert');
  if (a.status !== 'unmatched') throw bad('This alert has already been handled');
  const r = await bf.matchAlert(alertId, { studentId, by: req.user });
  if (!r?.payment) throw bad('Could not confirm this payment. Refresh and try again.');
  await audit.log(req, 'bankfeed.assigned', 'bank_alert', alertId, { student_id: studentId, amount: a.amount, payment_id: r.payment.id, receipt_no: r.payment.receipt_no, payer: a.payer });
  if (req.user.role !== 'ceo') {
    await notify({ role: 'ceo' }, { title: 'Bank credit assigned by hand', body: `${req.user.full_name} assigned ${ngn(a.amount)}${a.payer ? ' from ' + a.payer : ''} to ${st.full_name} (${st.student_code}).`, kind: 'payment', link: '#/payments?tab=bank', by: req.user.id });
  }
  res.json({ ok: true, payment: r.payment });
}));

router.post('/bank-feed/:id/ignore', requirePerm('payments.confirm'), h(async (req, res) => {
  const alertId = id(req.params.id);
  const reason = str(req.body.reason, 'Reason', { required: true, min: 3, max: 200 });
  const r = await db.one(`UPDATE bank_alerts SET status='ignored', note=$2, handled_by=$3, updated_at=now() WHERE id=$1 AND status='unmatched' RETURNING amount, payer`, [alertId, reason, req.user.id]);
  if (!r) throw bad('This alert has already been handled');
  await audit.log(req, 'bankfeed.ignored', 'bank_alert', alertId, { reason, amount: r.amount, payer: r.payer });
  if (req.user.role !== 'ceo') {
    await notify({ role: 'ceo' }, { title: 'Bank credit ignored', body: `${req.user.full_name} marked ${ngn(r.amount)}${r.payer ? ' from ' + r.payer : ''} as not a student payment: "${reason}".`, kind: 'alert', link: '#/payments?tab=bank', by: req.user.id });
  }
  res.json({ ok: true });
}));

/** Paste alerts (separated by a blank line) or a bank statement CSV. */
router.post('/bank-feed/import', requirePerm('bankfeed.import'), h(async (req, res) => {
  const kind = oneOf(req.body.kind || 'alerts', 'Type', ['alerts', 'statement'], { required: true });
  const text = String(req.body.text || '');
  if (text.length < 10) throw bad('Paste the alert text or statement first');
  if (text.length > 1_000_000) throw bad('That is too large. Import one month at a time.');
  const items = kind === 'statement' ? (bf.parseStatement(text) || []) : text.split(/\n\s*\n/).map((t) => t.trim()).filter(Boolean).slice(0, 300).map(bf.parseAlert);
  if (!items.length) throw bad(kind === 'statement' ? 'No transactions found. Export the statement as CSV with a header row.' : 'No alerts found');
  const tally = { total: items.length, matched: 0, unmatched: 0, duplicate: 0, ignored: 0, rejected: 0 };
  for (const p of items) {
    const r = await bf.ingest(p, { source: kind === 'statement' ? 'statement' : 'manual', sender: `import:${req.user.username}`, ip: ipOf(req), raw: p.text, trusted: req.user.role === 'ceo' });
    const k = r.duplicate ? 'duplicate' : r.status;
    tally[k] = (tally[k] || 0) + 1;
  }
  let missing = [];
  if (kind === 'statement') {
    const times = items.map((p) => p.txn_at).filter(Boolean).map((d) => d.getTime());
    if (times.length) {
      // Date-only rows are read as 12:00 Lagos (11:00 UTC): widen them to cover the whole day.
      const dateOnly = (t) => t % 864e5 === 11 * 3_600_000;
      const lo = Math.min(...times), hi = Math.max(...times);
      missing = await bf.reconcileStatement(new Date(dateOnly(lo) ? lo - 12 * 3_600_000 : lo), new Date(dateOnly(hi) ? hi + 12 * 3_600_000 - 1000 : hi));
    }
    tally.not_on_statement = missing.length;
  }
  await audit.log(req, 'bankfeed.imported', 'bank_alert', null, { kind, ...tally });
  res.json({ ...tally, missing });
}));

/** Show how an alert would be read, without saving anything. */
router.post('/bank-feed/parse-test', requirePerm('payments.view'), h(async (req, res) => {
  const text = String(req.body.text || '').slice(0, 20000);
  if (!text.trim()) throw bad('Paste an alert first');
  const p = bf.parseAlert(text);
  const s = await getSettings();
  const acct = String(s.bank.account_number || '');
  let student = null;
  if (p.student_code) student = await db.one(`SELECT u.full_name, sp.student_code FROM student_profiles sp JOIN users u ON u.id=sp.user_id WHERE upper(sp.student_code)=upper($1)`, [p.student_code]);
  res.json({ ...p, text: undefined, account_ok: !p.account_hint || !acct || acct.endsWith(p.account_hint), student });
}));

// ───────────── Setup (CEO) ─────────────
router.get('/bank-feed-setup', requirePerm('bankfeed.setup'), h(async (_req, res) => {
  const s = await getSettings();
  const f = s.bank_feed;
  const last = await db.one(`SELECT max(received_at) AS at, count(*) AS total FROM bank_alerts WHERE source IN ('sms','email')`);
  res.json({ enabled: !!f.enabled, auto_confirm: f.auto_confirm !== false, allowed_senders: f.allowed_senders || [], has_token: !!f.token_hash,
    token_hint: f.token_hint, token_created_at: f.token_created_at, last_alert_at: last.at, alerts_received: last.total, account_number: s.bank.account_number });
}));

router.put('/bank-feed-setup', requirePerm('bankfeed.setup'), h(async (req, res) => {
  const s = await getSettings();
  const b = req.body || {};
  const before = { ...s.bank_feed };
  const v = { ...s.bank_feed };
  if (b.enabled !== undefined) v.enabled = !!b.enabled;
  if (b.auto_confirm !== undefined) v.auto_confirm = !!b.auto_confirm;
  if (b.allowed_senders !== undefined) {
    const list = Array.isArray(b.allowed_senders) ? b.allowed_senders : String(b.allowed_senders || '').split(/[,\n]/);
    v.allowed_senders = list.map((x) => String(x).trim()).filter(Boolean).slice(0, 20).map((x) => x.slice(0, 80));
  }
  let token = null;
  if (b.regenerate_token) {
    token = 'mbf_' + crypto.randomBytes(24).toString('base64url');
    v.token_hash = bf.hashToken(token);
    v.token_hint = token.slice(-4);
    v.token_created_at = new Date().toISOString();
  }
  if (v.enabled && !v.token_hash) throw bad('Create a feed key first');
  if (v.enabled && !/^\d{10}$/.test(String(s.bank.account_number || ''))) throw bad('Set the school bank account (Settings → Bank) first');
  await setSetting('bank_feed', v, req.user.id);
  const strip = (o) => ({ enabled: o.enabled, auto_confirm: o.auto_confirm, allowed_senders: o.allowed_senders, token_hint: o.token_hint });
  await audit.log(req, token ? 'bankfeed.key_created' : 'settings.bank_feed_changed', 'settings', 'bank_feed', { before: strip(before), after: strip(v) });
  await notify({ roles: ['ceo', 'developer'] }, { title: token ? 'New bank feed key created' : 'Bank feed settings changed',
    body: `${req.user.full_name} ${token ? 'created a new bank feed key (ending …' + v.token_hint + '). The old key no longer works.' : 'changed the automatic payment confirmation settings.'}`, kind: 'alert', link: '#/settings?tab=bankfeed', by: req.user.id });
  res.json({ ok: true, token, token_hint: v.token_hint, enabled: v.enabled, auto_confirm: v.auto_confirm, allowed_senders: v.allowed_senders });
}));

module.exports = { pub, router };
