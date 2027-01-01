// Account deletion for the developer and the CEO, each confirmed with their own 4-digit delete PIN.
// An account with no kept records is removed completely. One with payments, lessons, certificates or sign-in
// history cannot be (those records are protected for the school's books and audit), so the person's details
// are erased instead: name, contacts, licence details and photos are wiped and the account can never sign in again.
const router = require('express').Router();
const bcrypt = require('bcryptjs');
const db = require('../db');
const audit = require('../audit');
const { requirePerm } = require('../auth');
const { notify } = require('../services');
const { passwordCheckLimiter } = require('../ratelimit');
const { h, str, id, bad, forbidden, notFound, HttpError } = require('../util');

const devOnly = [requirePerm('accounts.delete')];
// Whoever deletes, the other side is told: the developer's actions go to the CEO, the CEO's to the developer.
const watcher = (req) => ({ role: req.user.role === 'ceo' ? 'developer' : 'ceo' });
const ROLE_NAME = { ceo: 'CEO', developer: 'developer' };
const MAX_FAILS = 5;
const LOCK_MIN = 15;
const weakPin = (p) => /^(\d)\1{3}$/.test(p) || '0123456789'.includes(p) || '9876543210'.includes(p);

router.get('/dev/delete-pin', ...devOnly, h(async (req, res) => {
  const u = await db.one('SELECT delete_pin_hash IS NOT NULL AS set, delete_pin_locked_until FROM users WHERE id=$1', [req.user.id]);
  res.json({ set: u.set, locked_until: u.delete_pin_locked_until && new Date(u.delete_pin_locked_until) > new Date() ? u.delete_pin_locked_until : null });
}));

/** Create or change the delete PIN. Needs the developer's account password, so a borrowed session can't set one. */
router.post('/dev/delete-pin', ...devOnly, passwordCheckLimiter, h(async (req, res) => {
  const password = str(req.body.password, 'Your account password', { required: true, max: 200 });
  const pin = String(req.body.pin || '');
  if (!/^\d{4}$/.test(pin)) throw bad('The delete PIN must be exactly 4 digits');
  if (pin !== String(req.body.pin_confirm || '')) throw bad('The two PINs do not match');
  if (weakPin(pin)) throw bad('Choose a less obvious PIN (not 1234, 0000 and the like)');
  const u = await db.one('SELECT password_hash, delete_pin_hash FROM users WHERE id=$1', [req.user.id]);
  if (!(await bcrypt.compare(password, u.password_hash))) throw bad('Your account password is incorrect');
  await db.query('UPDATE users SET delete_pin_hash=$2, delete_pin_fails=0, delete_pin_locked_until=NULL WHERE id=$1', [req.user.id, await bcrypt.hash(pin, 11)]);
  await audit.log(req, u.delete_pin_hash ? 'dev.delete_pin_changed' : 'dev.delete_pin_created', 'user', req.user.id, {});
  await notify(watcher(req), { title: ROLE_NAME[req.user.role][0].toUpperCase() + ROLE_NAME[req.user.role].slice(1) + ' delete PIN ' + (u.delete_pin_hash ? 'changed' : 'created'), body: `${req.user.full_name} ${u.delete_pin_hash ? 'changed' : 'created'} the PIN used to confirm account deletions.`, kind: 'alert', link: '#/audit', by: req.user.id });
  res.json({ ok: true });
}));

/** Accounts the developer may delete (everyone except developers and the CEO). */
router.get('/dev/accounts', ...devOnly, h(async (req, res) => {
  const q = str(req.query.q, 'Search', { max: 60 });
  res.json(await db.many(
    `SELECT u.id, u.username, u.full_name, u.role, u.status, u.created_at, u.last_login_at, sp.student_code, sp.training_status,
            (EXISTS (SELECT 1 FROM payments p WHERE p.student_id=u.id) OR EXISTS (SELECT 1 FROM charges c WHERE c.student_id=u.id)
              OR EXISTS (SELECT 1 FROM certificates x WHERE x.student_id=u.id) OR EXISTS (SELECT 1 FROM training_sessions t WHERE t.student_id=u.id OR t.instructor_id=u.id)
              OR EXISTS (SELECT 1 FROM staff_reports r WHERE r.user_id=u.id)
              OR EXISTS (SELECT 1 FROM login_events l WHERE l.user_id=u.id)) AS has_records
       FROM users u LEFT JOIN student_profiles sp ON sp.user_id=u.id
      WHERE u.role NOT IN ('developer','ceo') AND u.status <> 'deleted'
        AND ($1::text IS NULL OR u.full_name ILIKE '%'||$1||'%' OR u.username ILIKE '%'||$1||'%' OR sp.student_code ILIKE '%'||$1||'%')
      ORDER BY u.created_at DESC LIMIT 100`, [q]));
}));

/** Erase a person who has kept records: their details go, the records (with amounts and dates) stay for the books. */
async function erase(c, u) {
  const label = `Deleted ${u.role === 'student' ? 'student' : 'user'} #${u.id}`;
  const photos = await c.one('SELECT u.avatar_upload_id AS a, sp.passport_upload_id AS p FROM users u LEFT JOIN student_profiles sp ON sp.user_id=u.id WHERE u.id=$1', [u.id]);
  await c.query(`UPDATE users SET full_name=$2, username=$3, phone=NULL, email=NULL, password_hash='!deleted', avatar_preset=NULL, avatar_upload_id=NULL,
                   status='deleted', deleted_at=now(), token_version=token_version+1, delete_pin_hash=NULL WHERE id=$1`,
    [u.id, label, `deleted-${u.id}-${Date.now().toString(36)}`]);
  await c.query(`UPDATE student_profiles SET gender=NULL, dob=NULL, address=NULL, next_of_kin=NULL, next_of_kin_phone=NULL, notes=NULL, licence=NULL,
                   passport_upload_id=NULL, dssp_error=NULL WHERE user_id=$1`, [u.id]);
  // Photos (passport, profile picture) are wiped; payment receipts stay as financial evidence.
  const ids = [photos.a, photos.p].filter(Boolean);
  if (ids.length) await c.query("UPDATE uploads SET data='\\x'::bytea, size=0, sha256='' WHERE id = ANY($1::int[])", [ids]);
  await c.query(`UPDATE enquiries SET full_name=$2, phone='—', email=NULL, details=NULL, message=NULL, username=NULL, password_hash=NULL, ip=NULL WHERE student_id=$1`, [u.id, label]);
  await c.query(`UPDATE push_subscriptions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL`, [u.id]);
  // Assistant conversations and what it learned can hold anything the person typed: wiped.
  await c.query(`UPDATE assistant_chats SET messages='[]', pending=NULL WHERE user_id=$1`, [u.id]);
  await c.query('DELETE FROM assistant_memory WHERE user_id=$1', [u.id]);
  // Their star ratings stay in the school's averages; what they wrote goes.
  await c.query(`UPDATE student_reviews SET comment='(removed)' WHERE student_id=$1`, [u.id]);
  await c.query(`UPDATE password_resets SET used_at=now() WHERE user_id=$1 AND used_at IS NULL`, [u.id]);
  if (u.full_name && u.full_name.length >= 3) {
    await c.query(`UPDATE notifications SET body=replace(body, $1, $2), title=replace(title, $1, $2) WHERE body LIKE '%'||$1||'%' OR title LIKE '%'||$1||'%'`, [u.full_name, label]);
  }
}

/**
 * Checks the signed-in developer's or CEO's 4-digit PIN. Wrong PINs count towards a lockout and the other side is
 * alerted when it locks. Used for account deletion and for changes made from the developer's database tools.
 */
async function verifyPin(req, pin, entity = 'user', entityId = null) {
  pin = String(pin || '');
  const me = await db.one('SELECT delete_pin_hash FROM users WHERE id=$1', [req.user.id]);
  if (!me.delete_pin_hash) throw bad('Create your PIN first (System → Accounts → Create PIN)');
  // Counted before the PIN is checked, in one step, so many guesses sent at the same moment can't slip past the limit.
  const t = await db.one(
    `UPDATE users SET delete_pin_fails = CASE WHEN delete_pin_locked_until IS NOT NULL THEN 1 ELSE delete_pin_fails + 1 END,
                      delete_pin_locked_until = CASE WHEN delete_pin_locked_until IS NULL AND delete_pin_fails + 1 >= $2 THEN now() + make_interval(mins => $3) END
      WHERE id=$1 AND (delete_pin_locked_until IS NULL OR delete_pin_locked_until <= now()) RETURNING delete_pin_fails AS fails`, [req.user.id, MAX_FAILS, LOCK_MIN]);
  if (!t) {
    me.delete_pin_locked_until = (await db.one('SELECT delete_pin_locked_until AS at FROM users WHERE id=$1', [req.user.id])).at;
    throw new HttpError(429, `Too many wrong PINs. PIN actions are locked until ${new Date(me.delete_pin_locked_until).toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit', timeZone: db.TZ })}.`);
  }
  if (!/^\d{4}$/.test(pin) || !(await bcrypt.compare(pin, me.delete_pin_hash))) {
    const fails = t.fails;
    const lock = fails >= MAX_FAILS;
    await audit.log(req, 'dev.delete_pin_wrong', entity, entityId, { attempt: fails, locked: lock });
    if (lock) await notify(watcher(req), { title: 'PIN actions locked', body: `${MAX_FAILS} wrong PINs were entered on ${req.user.full_name}'s ${ROLE_NAME[req.user.role]} account. Deletions and database changes are locked for ${LOCK_MIN} minutes.`, kind: 'alert', link: '#/audit' });
    throw bad(lock ? `Wrong PIN. PIN actions are now locked for ${LOCK_MIN} minutes and the ${req.user.role === 'ceo' ? 'developer has' : 'CEO has'} been alerted.` : `Wrong PIN. ${MAX_FAILS - fails} attempt${MAX_FAILS - fails === 1 ? '' : 's'} left.`);
  }
  await db.query('UPDATE users SET delete_pin_fails=0, delete_pin_locked_until=NULL WHERE id=$1', [req.user.id]);
}

router.post('/dev/accounts/:id/delete', ...devOnly, h(async (req, res) => {
  const uid = id(req.params.id);
  if (uid === req.user.id) throw bad('You cannot delete your own account');
  await verifyPin(req, req.body.pin, 'user', uid);
  const out = await db.tx(async (c) => {
    const u = await c.one(`SELECT u.id, u.username, u.full_name, u.role, u.status, sp.student_code FROM users u LEFT JOIN student_profiles sp ON sp.user_id=u.id WHERE u.id=$1 FOR UPDATE OF u`, [uid]);
    if (!u || u.status === 'deleted') throw notFound('Account');
    if (['developer', 'ceo'].includes(u.role)) throw forbidden('Developer and CEO accounts cannot be deleted here');
    // Try complete removal; if any kept record refers to the person, erase their details instead.
    let mode = 'removed';
    await c.query('SAVEPOINT remove_try');
    try { await c.query('SELECT marvel_remove_account($1)', [uid]); }
    catch { await c.query('ROLLBACK TO SAVEPOINT remove_try'); mode = 'erased'; await erase(c, u); }
    await audit.log(req, 'account.deleted', 'user', uid, { mode, role: u.role, username: u.username, student_code: u.student_code }, c);
    await notify(watcher(req), { title: 'Account deleted', body: `${req.user.full_name} deleted the ${u.role} account ${u.student_code || '@' + u.username} (${mode === 'removed' ? 'removed completely' : 'personal details erased; payment and training records kept'}).`, kind: 'alert', link: '#/audit', by: req.user.id }, c);
    return { mode, name: u.full_name };
  });
  res.json(out);
}));

module.exports = { router, verifyPin };
