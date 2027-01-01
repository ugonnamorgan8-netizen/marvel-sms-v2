const router = require('express').Router();
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const mail = require('../mail');
const { rateLimit, store, ipKey, passwordCheckLimiter } = require('../ratelimit');
const db = require('../db');
const audit = require('../audit');
const { startSession, endSession, clear, permsFor, mayConfirm, ROLE_LABEL } = require('../auth');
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
  if (!u) {
    // A self-registered student whose application the school has not approved yet gets a clear answer (only with the right password).
    const app = await db.one(`SELECT password_hash FROM enquiries WHERE lower(username) = lower($1) AND status IN ('new','contacted') AND password_hash IS NOT NULL ORDER BY id DESC LIMIT 1`, [username]);
    if (app && await bcrypt.compare(password, app.password_hash)) return fail('awaiting_approval', 'Your registration is waiting for the school to approve it. You can sign in as soon as it is approved.');
    if (!app) await bcrypt.compare(password, DUMMY_HASH);
    return fail('unknown_user');
  }
  // The attempt is counted before the password is checked, in one step, so many guesses sent at the same moment can't slip past the lock.
  const t = await db.one(
    `UPDATE users SET failed_logins = CASE WHEN locked_until IS NOT NULL THEN 1 ELSE failed_logins + 1 END,
                      locked_until = CASE WHEN locked_until IS NULL AND failed_logins + 1 >= 5 THEN now() + interval '15 minutes' END
      WHERE id = $1 AND (locked_until IS NULL OR locked_until <= now()) RETURNING failed_logins AS n`, [u.id]);
  if (!t) {
    return fail('locked', 'Account temporarily locked after failed attempts. Try again later or contact the office.');
  }
  if (!(await bcrypt.compare(password, u.password_hash))) {
    if (t.n >= 5) {
      await notify({ role: 'ceo' }, { title: 'Account locked', body: `${u.full_name} (@${u.username}, ${u.role}) was locked after 5 wrong passwords from ${ip}.`, kind: 'alert', link: '#/oversight' }).catch(() => {});
      return fail('locked_now', 'Too many wrong passwords. This account is locked for 15 minutes — the CEO has been alerted.');
    }
    return fail('bad_password');
  }
  await db.query('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = $1', [u.id]);
  if (u.status !== 'active') return fail('suspended', 'This account is suspended. Contact the school office.');
  const s = await getSettings();
  if (s.maintenance?.on && u.role !== 'developer') return fail('maintenance', s.maintenance.message);

  await db.query('UPDATE users SET last_login_at = now(), last_seen_at = now() WHERE id = $1', [u.id]);
  await db.query('INSERT INTO login_events (user_id, username, success, ip, user_agent) VALUES ($1,$2,true,$3,$4)', [u.id, u.username, ip, ua]);
  await db.query(
    `INSERT INTO daily_activity (user_id, day) VALUES ($1, (now() AT TIME ZONE $2)::date)
     ON CONFLICT (user_id, day) DO UPDATE SET hits = daily_activity.hits + 1, last_at = now()`, [u.id, db.TZ]);
  await startSession(res, u);
  res.json({ ok: true });
}));

router.post('/logout', h(async (req, res) => {
  clear(res);
  await endSession(req);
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
      phone: u.phone, email: u.email, avatar: u.avatar, must_change_password: u.must_change_password, is_test: !!u.is_test, can_edit_plan: !!u.can_edit_plan, student },
    perms: [...permsFor(u.role), ...(require('./extenrol').canShare(u) ? ['enrol.share'] : []), ...(require('../discounts').canDiscount(u) ? ['discount.give'] : []), ...(mayConfirm(u) ? ['payments.confirm'] : [])],
    bank: s.bank,
    auto_confirm: !!s.bank_feed?.enabled,
    ...pub,
  });
}));

router.post('/change-password', passwordCheckLimiter, h(async (req, res) => {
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
  await startSession(res, upd); // keep this device signed in, sign out all others
  res.json({ ok: true });
}));

/**
 * Reset links go to the email address, so whoever changes it can take over the account: the current password is needed,
 * even on a phone that is already signed in. The phone number alone can be changed without it.
 */
const checkingPassword = (req, res, next) => (req.body.current ? passwordCheckLimiter(req, res, next) : next());
router.put('/profile', checkingPassword, h(async (req, res) => {
  if (!req.user) throw new HttpError(401, 'Please sign in');
  const phone = phoneOk(req.body.phone, 'Phone');
  const email = req.body.email === undefined ? req.user.email : emailOk(req.body.email, 'Email');
  const emailChanged = (email || null) !== (req.user.email || null);
  if (emailChanged) {
    const current = str(req.body.current, 'Current password', { max: 200 });
    if (!current) throw bad('Enter your current password to change your email address');
    const u = await db.one('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
    if (!(await bcrypt.compare(current, u.password_hash))) throw bad('Current password is incorrect');
  }
  await db.query('UPDATE users SET phone = $2, email = $3 WHERE id = $1', [req.user.id, phone, email]);
  await audit.log(req, 'user.profile_updated', 'user', req.user.id, { phone, email });
  if (emailChanged) await notify({ user: req.user.id }, { title: 'Email address changed', body: 'The email address on your account was changed. If this wasn\u2019t you, change your password and tell the school office straight away.', kind: 'alert', link: '#/profile' });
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

// ───── Forgotten password ─────
// The reply is always the same, so it never reveals whether an account or an email address exists. With an email on
// file (and email configured) a one-time link valid for 30 minutes is sent; otherwise the office is asked to help.
const forgotLimiter = [
  rateLimit({ windowMs: 60 * 60_000, limit: 30, standardHeaders: true, legacyHeaders: false, store: store('forgotip'), keyGenerator: ipKey,
    message: { error: 'Too many reset requests. Try again later.' } }),
  rateLimit({ windowMs: 60 * 60_000, limit: 3, standardHeaders: true, legacyHeaders: false, store: store('forgot'),
    keyGenerator: (req) => String(req.body?.username || '').trim().toLowerCase().slice(0, 64) || ipKey(req),
    message: { error: 'A reset was already requested for this account. Check your email or ask the office.' } }),
];
const FORGOT_REPLY = { ok: true, message: 'If this account has an email address on file, a reset link is on its way (check spam too). Otherwise the school office has been told and will reset it for you.' };
const sha256 = (t) => crypto.createHash('sha256').update(t).digest('hex');
const publicBase = (req) => (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');

router.post('/forgot', forgotLimiter, h(async (req, res) => {
  const username = str(req.body.username, 'Username', { required: true, max: 80 });
  const u = await db.one(`SELECT id, username, full_name, email, role, status FROM users WHERE lower(username) = lower($1)`, [username]);
  if (!u || u.status !== 'active') return res.json(FORGOT_REPLY);
  const s = await getSettings();
  if (u.email && mail.enabled()) {
    const token = crypto.randomBytes(32).toString('base64url');
    await db.tx(async (c) => {
      await c.query('UPDATE password_resets SET used_at = now() WHERE user_id = $1 AND used_at IS NULL', [u.id]); // older links stop working
      await c.query(`INSERT INTO password_resets (user_id, token_hash, expires_at, ip) VALUES ($1, $2, now() + interval '30 minutes', $3)`, [u.id, sha256(token), ipOf(req)]);
    });
    await audit.log(req, 'auth.reset_requested', 'user', u.id, { via: 'email' });
    const link = `${publicBase(req)}/reset?t=${token}`;
    const school = s.school?.name || 'Marvel Driving School';
    const first = (u.full_name || '').split(' ')[0] || 'there';
    const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
    // Sent after the reply so the response time is the same whether or not an email goes out.
    const sending = mail.send({
      to: u.email,
      subject: `Reset your ${school} password`,
      text: `Hello ${first},\n\nSomeone (hopefully you) asked to reset the password for ${u.username}.\nOpen this link within 30 minutes to choose a new password:\n\n${link}\n\nIf you didn't ask for this, ignore this email; your password stays the same.\n\n${school}`,
      html: `<p>Hello ${esc(first)},</p><p>Someone (hopefully you) asked to reset the password for <b>${esc(u.username)}</b>.</p>
        <p><a href="${esc(link)}" style="display:inline-block;background:#e0157a;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">Choose a new password</a></p>
        <p>The link works once and expires in 30 minutes. If you didn't ask for this, ignore this email; your password stays the same.</p><p>${esc(school)}</p>`,
    }).catch((e) => console.error('[mail] reset email failed', e.message));
    res.json(FORGOT_REPLY);
    if (process.env.VERCEL) { try { require('@vercel/functions').waitUntil(sending); } catch { /* not on Vercel */ } }
    return;
  }
  // No email on file (or email not set up): ask whoever can reset this account.
  const recent = await db.one(`SELECT 1 FROM notifications WHERE title = 'Password reset requested' AND body LIKE $1 AND created_at > now() - interval '1 hour'`,
    [`%(@${u.username.replace(/[\\%_]/g, '\\$&')})%`]);
  if (!recent) {
    const roles = u.role === 'student' ? ['receptionist', 'admin'] : ['ceo', 'developer'];
    await notify({ roles }, { title: 'Password reset requested', body: `${u.full_name} (@${u.username}) can't sign in and asked for a password reset. Reset it from their ${u.role === 'student' ? 'student' : 'staff'} page and give them the temporary password in person.`, kind: 'alert', link: u.role === 'student' ? `#/students/${u.id}` : '#/staff' });
  }
  await audit.log(req, 'auth.reset_requested', 'user', u.id, { via: 'office' });
  res.json(FORGOT_REPLY);
}));

const resetLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 20, standardHeaders: true, legacyHeaders: false, store: store('reset'), keyGenerator: ipKey,
  message: { error: 'Too many attempts. Try again in 15 minutes.' } });

router.post('/reset', resetLimiter, h(async (req, res) => {
  const token = str(req.body.token, 'Reset link', { required: true, max: 100 });
  const next = str(req.body.password, 'New password', { required: true, max: 200 });
  validatePassword(next);
  const hash = await bcrypt.hash(next, 11);
  const done = await db.tx(async (c) => {
    const r = await c.one(
      `UPDATE password_resets SET used_at = now() WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() RETURNING user_id`, [sha256(token)]);
    if (!r) return null;
    return c.one(`UPDATE users SET password_hash = $2, must_change_password = false, token_version = token_version + 1, failed_logins = 0, locked_until = NULL
                   WHERE id = $1 AND status = 'active' RETURNING id, full_name`, [r.user_id, hash]);
  });
  if (!done) throw bad('This reset link has expired or was already used. Ask for a new one from the sign-in page.');
  await audit.log(req, 'auth.password_reset', 'user', done.id, { via: 'email' });
  await notify({ user: done.id }, { title: 'Password changed', body: 'Your password was reset using a link sent to your email. If this wasn\u2019t you, tell the school office straight away.', kind: 'alert' });
  res.json({ ok: true });
}));

module.exports = { router, validatePassword };
