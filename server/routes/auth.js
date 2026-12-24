const router = require('express').Router();
const bcrypt = require('bcryptjs');
const { rateLimit, store, ipKey } = require('../ratelimit');
const db = require('../db');
const audit = require('../audit');
const { issue, clear, permsFor, ROLE_LABEL } = require('../auth');
const { getSettings, notify } = require('../services');
const { h, str, bad, HttpError, ipOf, phone: phoneOk, email: emailOk } = require('../util');

// Compared against when the username does not exist, so response time doesn't reveal valid usernames.
// A fixed hash (same cost, 11) of a random secret nobody knows: computing one at startup cost ~300 ms per cold start.
const DUMMY_HASH = '$2b$11$s4kNIgez5A0wCm5aT85Vy.KjqH.piZKsZ9.Vqpo1WIlplejBX057a';
const AVATAR_PRESET = /^preset:[a-z]{2,20}:#[0-9a-f]{6}$/;

// Sign-in limits: per address + username (one person's typos never lock out a classroom on a shared mobile address),
// plus an overall per-address cap against trying many accounts. Each account also locks after 5 wrong passwords.
// The per-address cap is high because Nigerian mobile networks put thousands of phones behind one address, and a
// whole class may sign in at once; bcrypt keeps each guess slow and the per-account limits stop targeted guessing.
const LOGIN_IP_LIMIT = Math.max(50, Number(process.env.LOGIN_IP_LIMIT) || 1500);
const loginMsg = { error: 'Too many sign-in attempts. Try again in 15 minutes.' };
const loginLimiter = [
  rateLimit({ windowMs: 15 * 60_000, limit: LOGIN_IP_LIMIT, standardHeaders: true, legacyHeaders: false, store: store('loginip'), keyGenerator: ipKey, message: loginMsg }),
  rateLimit({ windowMs: 15 * 60_000, limit: 20, standardHeaders: true, legacyHeaders: false, store: store('login'), message: loginMsg,
    keyGenerator: (req) => ipKey(req) + '|' + String(req.body?.username || '').trim().toLowerCase().slice(0, 64) }),
];

function validatePassword(p) {
  if (!p || p.length < 8) throw bad('Password must be at least 8 characters');
  // bcrypt only uses the first 72 bytes; refuse longer ones so two long passwords can't share a prefix and both work.
  if (Buffer.byteLength(p, 'utf8') > 72) throw bad('Password is too long (72 characters at most)');
  if (!/[A-Za-z]/.test(p) || !/\d/.test(p)) throw bad('Password must contain letters and numbers');
}

router.post('/login', loginLimiter, h(async (req, res) => {
  const username = str(req.body.username, 'Username', { required: true, max: 80 });
  const password = str(req.body.password, 'Password', { required: true, max: 200 });
  const ip = ipOf(req);
  const ua = String(req.headers['user-agent'] || '').slice(0, 300);
  const u = await db.one('SELECT * FROM users WHERE lower(username) = lower($1)', [username]);
  const fail = async (reason, msg = 'Incorrect username or password') => {
    await db.query('INSERT INTO login_events (user_id, username, success, reason, ip, user_agent) VALUES ($1,$2,false,$3,$4,$5)',
      [u?.id || null, username, reason, ip, ua]);
    throw new HttpError(401, msg);
  };
  if (!u) { await bcrypt.compare(password, DUMMY_HASH); return fail('unknown_user'); }
  if (u.locked_until && new Date(u.locked_until) > new Date()) {
    return fail('locked', 'Account temporarily locked after failed attempts. Try again later or contact the office.');
  }
  if (!(await bcrypt.compare(password, u.password_hash))) {
    const n = u.failed_logins + 1;
    await db.query(
      `UPDATE users SET failed_logins = $2, locked_until = CASE WHEN $3::boolean THEN now() + interval '15 minutes' END WHERE id = $1`,
      [u.id, n >= 5 ? 0 : n, n >= 5]
    );
    if (n >= 5) {
      await notify({ role: 'ceo' }, { title: 'Account locked', body: `${u.full_name} (@${u.username}, ${u.role}) was locked after 5 wrong passwords from ${ip}.`, kind: 'alert', link: '#/oversight' }).catch(() => {});
      return fail('locked_now', 'Too many wrong passwords. This account is locked for 15 minutes — the CEO has been alerted.');
    }
    return fail('bad_password');
  }
  if (u.status !== 'active') return fail('suspended', 'This account is suspended. Contact the school office.');
  const s = await getSettings();
  if (s.maintenance?.on && u.role !== 'developer') return fail('maintenance', s.maintenance.message);

  await db.query('UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = now(), last_seen_at = now() WHERE id = $1', [u.id]);
  await db.query('INSERT INTO login_events (user_id, username, success, ip, user_agent) VALUES ($1,$2,true,$3,$4)', [u.id, u.username, ip, ua]);
  await db.query(
    `INSERT INTO daily_activity (user_id, day) VALUES ($1, (now() AT TIME ZONE $2)::date)
     ON CONFLICT (user_id, day) DO UPDATE SET hits = daily_activity.hits + 1, last_at = now()`, [u.id, db.TZ]);
  issue(res, u);
  res.json({ ok: true });
}));

router.post('/logout', h(async (req, res) => {
  clear(res);
  res.json({ ok: true });
}));

/** Sign out of every device: bump token version. */
router.post('/logout-all', h(async (req, res) => {
  if (!req.user) throw new HttpError(401, 'Please sign in');
  await db.query('UPDATE users SET token_version = token_version + 1 WHERE id = $1', [req.user.id]);
  clear(res);
  res.json({ ok: true });
}));

router.get('/me', h(async (req, res) => {
  const s = await getSettings();
  const pub = { school: s.school, maintenance: s.maintenance };
  if (!req.user) return res.json({ user: null, ...pub });
  const u = req.user;
  let student = null;
  if (u.role === 'student') {
    student = await db.one('SELECT student_code, certificate_name FROM student_profiles WHERE user_id = $1', [u.id]);
  }
  res.json({
    user: { id: u.id, username: u.username, role: u.role, role_label: ROLE_LABEL[u.role], full_name: u.full_name,
      phone: u.phone, email: u.email, avatar: u.avatar, must_change_password: u.must_change_password, student },
    perms: permsFor(u.role),
    bank: s.bank,
    auto_confirm: !!s.bank_feed?.enabled,
    ...pub,
  });
}));

router.post('/change-password', h(async (req, res) => {
  if (!req.user) throw new HttpError(401, 'Please sign in');
  const current = str(req.body.current, 'Current password', { required: true, max: 200 });
  const next = str(req.body.next, 'New password', { required: true, max: 200 });
  validatePassword(next);
  if (current === next) throw bad('New password must be different');
  const u = await db.one('SELECT password_hash, token_version FROM users WHERE id = $1', [req.user.id]);
  if (!(await bcrypt.compare(current, u.password_hash))) throw bad('Current password is incorrect');
  const hash = await bcrypt.hash(next, 11);
  const upd = await db.one(
    `UPDATE users SET password_hash = $2, must_change_password = false, token_version = token_version + 1
      WHERE id = $1 RETURNING id, token_version`, [req.user.id, hash]);
  await audit.log(req, 'auth.password_changed', 'user', req.user.id);
  issue(res, upd); // keep this device signed in, sign out all others
  res.json({ ok: true });
}));

router.put('/profile', h(async (req, res) => {
  if (!req.user) throw new HttpError(401, 'Please sign in');
  const phone = phoneOk(req.body.phone, 'Phone');
  const email = emailOk(req.body.email, 'Email');
  await db.query('UPDATE users SET phone = $2, email = $3 WHERE id = $1', [req.user.id, phone, email]);
  await audit.log(req, 'user.profile_updated', 'user', req.user.id, { phone, email });
  res.json({ ok: true });
}));

/** Set a profile photo (an upload with purpose 'avatar' owned by the caller), a preset avatar, or clear it. */
router.put('/avatar', h(async (req, res) => {
  if (!req.user) throw new HttpError(401, 'Please sign in');
  const { upload_id, preset } = req.body || {};
  if (upload_id) {
    const up = await db.one(`SELECT id FROM uploads WHERE id = $1 AND owner_id = $2 AND purpose = 'avatar'`, [Number(upload_id) || 0, req.user.id]);
    if (!up) throw bad('Upload a photo first');
    await db.query('UPDATE users SET avatar_upload_id = $2, avatar_preset = NULL WHERE id = $1', [req.user.id, up.id]);
  } else if (preset) {
    if (typeof preset !== 'string' || !AVATAR_PRESET.test(preset)) throw bad('Invalid avatar');
    await db.query('UPDATE users SET avatar_upload_id = NULL, avatar_preset = $2 WHERE id = $1', [req.user.id, preset]);
  } else {
    await db.query('UPDATE users SET avatar_upload_id = NULL, avatar_preset = NULL WHERE id = $1', [req.user.id]);
  }
  const r = await db.one(`SELECT CASE WHEN avatar_upload_id IS NOT NULL THEN 'up:' || avatar_upload_id ELSE avatar_preset END AS avatar FROM users WHERE id = $1`, [req.user.id]);
  res.json({ ok: true, avatar: r.avatar });
}));

module.exports = { router, validatePassword };
