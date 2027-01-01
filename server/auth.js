const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const db = require('./db');
const { HttpError, forbidden } = require('./util');

const SECRET = process.env.JWT_SECRET;
if (!SECRET || SECRET.length < 24) {
  console.error('JWT_SECRET must be set to a long random string.');
  process.exit(1);
}
const PROD = process.env.NODE_ENV === 'production';
// __Host- prefix (HTTPS only): the browser refuses the cookie unless it is Secure, host-only and Path=/,
// so a sibling subdomain can never plant or overwrite the session.
const COOKIE = PROD ? '__Host-msid' : 'msid';
const JWT_OPTS = { algorithms: ['HS256'], issuer: 'marvel-sms', audience: 'marvel-sms' };
// Sessions end by themselves after this many minutes without anyone using the app (each real use renews them).
const SESSION_IDLE_MIN = Math.max(5, Number(process.env.SESSION_IDLE_MIN) || 20);
const MAX_AGE_MS = SESSION_IDLE_MIN * 60_000;
const RENEW_AFTER_S = 120;
// However much it is used, a sign-in ends after this long, so a stolen session can't be kept alive for ever.
const SESSION_MAX_S = 12 * 3600;

const ROLES = ['developer', 'ceo', 'admin', 'receptionist', 'instructor', 'student'];
const STAFF = ['ceo', 'admin', 'receptionist', 'instructor'];
const ROLE_LABEL = {
  developer: 'Developer',
  ceo: 'CEO / Supervisor',
  admin: 'Admin',
  receptionist: 'Receptionist',
  instructor: 'Instructor',
  student: 'Student',
};

/**
 * Permission matrix — the single source of truth for who may do what.
 * The client receives the caller's list to shape its UI; the server enforces it.
 */
const PERMS = {
  'students.view':        ['ceo', 'admin', 'receptionist', 'instructor', 'developer'],
  'students.manage':      ['ceo', 'admin', 'receptionist'],
  'staff.view':           ['ceo', 'admin', 'developer'],
  'staff.manage':         ['ceo', 'admin', 'developer'],
  'sessions.view':        ['ceo', 'admin', 'receptionist', 'instructor'],
  'sessions.schedule':    ['ceo', 'admin', 'receptionist'],
  'sessions.teach':       ['instructor'],
  'payments.view':        ['ceo', 'admin', 'receptionist'],
  'payments.record':      ['ceo', 'admin', 'receptionist'],
  'payments.confirm':     ['ceo'], // and staff the CEO chooses: see mayConfirm
  'payments.reconcile':   ['ceo'],
  'bankfeed.import':      ['ceo', 'admin'],
  'bankfeed.setup':       ['ceo'],
  'charges.manage':       ['ceo', 'admin', 'receptionist'],
  'expenses.record':      ['ceo', 'admin', 'receptionist'],
  'expenses.view':        ['ceo', 'admin'],
  'cbt.manage':           ['ceo', 'admin', 'instructor'],
  'cbt.results':          ['ceo', 'admin', 'instructor'],
  'certificates.manage':  ['ceo', 'admin', 'receptionist', 'developer'],
  'certificates.approve': ['ceo', 'admin', 'receptionist', 'developer'],
  'certificates.design':  ['ceo', 'developer'],
  'enquiries.manage':     ['ceo', 'admin', 'receptionist'],
  'dssp.enrol':           ['ceo', 'admin'],
  'notifications.send':   ['ceo', 'admin', 'receptionist', 'instructor', 'developer'],
  'reports.view':         ['ceo', 'admin'],
  'approvals.decide':     ['ceo'],
  'approvals.request':    ['admin', 'receptionist', 'instructor'],
  'oversight.view':       ['ceo'],
  'audit.view':           ['ceo', 'developer'],
  'settings.business':    ['ceo'],
  'fleet.manage':         ['ceo', 'admin'],
  'attendance.clock':     ['admin', 'receptionist', 'instructor'],
  'attendance.view':      ['ceo', 'admin'],
  'dailyreport.write':    ['admin', 'receptionist', 'instructor'],
  'dailyreport.view':     ['ceo'],
  'reviews.write':        ['student'],
  'reviews.view':         ['ceo'],
  'system.manage':        ['developer'],
  'accounts.delete':      ['developer', 'ceo'],
};
/** Test accounts are hidden from everyone except the developer and other test accounts. */
const seesTest = (user) => !!user && (user.role === 'developer' || !!user.is_test);
const permsFor = (role) => Object.keys(PERMS).filter((p) => PERMS[p].includes(role));
/** Admins and receptionists confirm payments only while the CEO has switched it on for them (users.can_confirm_payments). */
const CONFIRM_ROLES = ['admin', 'receptionist'];
const mayConfirm = (u) => !!u && u.can_confirm_payments === true && CONFIRM_ROLES.includes(u.role);
const can = (user, perm) => !!user && ((PERMS[perm] || []).includes(user.role) || (perm === 'payments.confirm' && mayConfirm(user)));

/** Which roles each role may create/manage. */
const MANAGEABLE = {
  developer: ['developer', 'ceo', 'admin', 'receptionist', 'instructor'],
  ceo: ['admin', 'receptionist', 'instructor'],
  admin: ['receptionist', 'instructor'],
};

/** Starts a new signed-in session, recorded in sign_ins so that signing out can really end it. */
async function startSession(res, user) {
  const sid = crypto.randomUUID();
  await db.query('INSERT INTO sign_ins (id, user_id) VALUES ($1, $2)', [sid, user.id]);
  issue(res, user, sid, Math.floor(Date.now() / 1000));
}
/**
 * Ends this cookie's session, and with it every copy of the cookie. An expired cookie counts too: a stolen copy may have
 * been kept alive after the owner's own one ran out.
 */
async function endSession(req) {
  let p;
  try { p = jwt.verify(req.cookies?.[COOKIE] || '', SECRET, { ...JWT_OPTS, ignoreExpiration: true }); } catch { return; }
  if (p.sid) await db.query('UPDATE sign_ins SET ended_at = now() WHERE id = $1 AND user_id = $2 AND ended_at IS NULL', [p.sid, p.uid]);
}
/** since: when the person really signed in (seconds); renewals carry it and the session's id over. */
function issue(res, user, sid, since) {
  const token = jwt.sign({ uid: user.id, tv: user.token_version, sid, since }, SECRET,
    { expiresIn: SESSION_IDLE_MIN * 60, algorithm: 'HS256', issuer: JWT_OPTS.issuer, audience: JWT_OPTS.audience });
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: PROD,
    maxAge: MAX_AGE_MS,
    path: '/',
  });
}
function clear(res) {
  res.clearCookie(COOKIE, { path: '/', httpOnly: true, sameSite: 'lax', secure: PROD });
}

/** SQL expression for a user's avatar: 'up:<uploadId>' (photo), 'preset:<icon>:<colour>' or NULL (initials). */
const AVATAR_SQL = (t = 'u', as = 'avatar') =>
  `CASE WHEN ${t}.avatar_upload_id IS NOT NULL THEN 'up:' || ${t}.avatar_upload_id ELSE ${t}.avatar_preset END AS ${as}`;

const seenCache = new Map(); // uid -> last time we wrote last_seen (throttle DB writes)

/** Loads req.user if a valid session cookie is present. Never throws. */
async function loadUser(req, res, next) {
  const token = req.cookies?.[COOKIE];
  if (!token) return next();
  try {
    // maxAge also ends the week-long sessions issued before automatic sign-out existed.
    const p = jwt.verify(token, SECRET, { ...JWT_OPTS, maxAge: SESSION_IDLE_MIN * 60 });
    const since = p.since ?? p.iat;
    if (!p.sid) return next(); // from before sessions were recorded: sign in again
    if (Date.now() / 1000 - since > SESSION_MAX_S) return next();
    const u = await db.one(
      `SELECT id, username, role, full_name, phone, email, status, must_change_password, token_version, created_at, can_share_enrol, can_give_discount, can_confirm_payments, can_edit_plan, is_test,
              ${AVATAR_SQL('users')}
         FROM users WHERE id = $1 AND EXISTS (SELECT 1 FROM sign_ins s WHERE s.id = $2 AND s.user_id = users.id AND s.ended_at IS NULL)`,
      [p.uid, p.sid]
    );
    if (u && u.status === 'active' && u.token_version === p.tv) {
      req.user = u;
      // Renew while a person is using the app (the app sends X-Active: 0 for its own background checks).
      if (Date.now() / 1000 - p.iat > RENEW_AFTER_S && req.get('X-Active') !== '0' && !req.path.startsWith('/auth/log')) issue(res, u, p.sid, since);
      const now = Date.now();
      if ((seenCache.get(u.id) || 0) < now - 5 * 60_000) {
        seenCache.set(u.id, now);
        db.query(
          `WITH t AS (SELECT (now() AT TIME ZONE $2)::date AS d)
           INSERT INTO daily_activity (user_id, day) SELECT $1, d FROM t
           ON CONFLICT (user_id, day) DO UPDATE SET hits = daily_activity.hits + 1, last_at = now()`,
          [u.id, db.TZ]
        ).catch(() => {});
        db.query('UPDATE users SET last_seen_at = now() WHERE id = $1', [u.id]).catch(() => {});
      }
    }
  } catch {
    /* invalid/expired token → anonymous */
  }
  next();
}

function requireAuth(req, _res, next) {
  if (!req.user) return next(new HttpError(401, 'Please sign in'));
  // Until a temporary password is changed, only the password/profile endpoints work.
  if (req.user.must_change_password && !req.path.startsWith('/auth/')) {
    return next(new HttpError(428, 'You must change your password first'));
  }
  next();
}
const requirePerm = (...perms) => (req, _res, next) =>
  perms.some((p) => can(req.user, p)) ? next() : next(forbidden());
const requireRole = (...roles) => (req, _res, next) =>
  req.user && roles.includes(req.user.role) ? next() : next(forbidden());

module.exports = {
  ROLES, STAFF, ROLE_LABEL, PERMS, MANAGEABLE, permsFor, can, mayConfirm, CONFIRM_ROLES,
  startSession, endSession, clear, loadUser, requireAuth, requirePerm, requireRole, AVATAR_SQL, seesTest,
};
