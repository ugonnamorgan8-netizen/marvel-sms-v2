// External DSSP enrolment by shareable link.
// The CEO (and staff the CEO allows) create links. Someone outside the school opens the link, fills in only the
// enrolment form and taps Enrol: the details are recorded here and the person is enrolled on the live DSSP portal
// automatically in the background. Staff see each record and its DSSP result, and can retry a failed one.
const crypto = require('crypto');
const pub = require('express').Router();
const router = require('express').Router();
const db = require('../db');
const audit = require('../audit');
const dssp = require('../dssp');
const { requirePerm, can } = require('../auth');
const { notify, getSettings } = require('../services');
const { rateLimit, store } = require('../ratelimit');
const { h, str, id, num, bad, forbidden, notFound, HttpError, ipOf } = require('../util');
const { studentFields } = require('./people');

const SHARER_ROLES = ['admin', 'receptionist', 'instructor'];
/** The CEO always may; other staff only when the CEO has switched it on for them. */
const canShare = (u) => !!u && (u.role === 'ceo' || (u.can_share_enrol && SHARER_ROLES.includes(u.role)));
const sharerOnly = (req, _res, next) => next(canShare(req.user) ? undefined : forbidden('You have not been given access to enrolment links'));
const ceoOnly = (req, _res, next) => next(req.user?.role === 'ceo' ? undefined : forbidden('Only the CEO can do that'));

// Only accepted forms count (a typo never locks anyone out), and the limit allows for many people sharing one mobile
// network address. Each link can also be capped to a number of people.
const submitLimiter = rateLimit({ windowMs: 60 * 60_000, limit: 30, skipFailedRequests: true, standardHeaders: true, legacyHeaders: false, store: store('extenrol'),
  message: { error: 'Too many enrolments from this connection. Please try again in an hour.' } });

const CONFIRM = (school) => `Your enrolment form has been submitted to ${school} for enrolment and further processing. The school will contact you with the next steps.`;

/** A link that can still be used, or null. */
const LIVE_LINK = `revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now()) AND (max_uses IS NULL OR uses < max_uses)`;

// ───── Public: the form behind the link ─────
pub.get('/public/enrol/:token', h(async (req, res) => {
  const token = String(req.params.token || '');
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) throw notFound('Enrolment link');
  const l = await db.one(`SELECT id, label, ${LIVE_LINK} AS live FROM enrol_links WHERE token=$1`, [token]);
  if (!l) throw notFound('Enrolment link');
  const s = await getSettings();
  if (!l.live) throw new HttpError(410, 'This enrolment link has expired or been switched off. Ask the school for a new one.');
  res.json({ school: s.school.name, label: l.label, choices: await dssp.choices() });
}));

pub.post('/public/enrol/:token', submitLimiter, h(async (req, res) => {
  const token = String(req.params.token || '');
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) throw notFound('Enrolment link');
  const b = req.body || {};
  if (b.website) return res.status(201).json({ ok: true }); // honeypot: bots fill hidden fields
  const f = studentFields({ ...b, full_name: null, course_id: null, instructor_id: null, start_date: null, notes: null, license_class: null, dssp_ref: null, transmission: null }, { licenceRequired: true });
  for (const [k, label] of [['gender', 'Gender'], ['dob', 'Date of birth'], ['address', 'Contact address'], ['email', 'Email address'], ['phone', 'Phone number'], ['next_of_kin_phone', 'Next of kin number']]) {
    if (!f[k]) throw bad(`${label} is required`);
  }
  if (!dssp.localPhone(f.phone)) throw bad('Enter a valid Nigerian phone number');
  if (!dssp.localPhone(f.next_of_kin_phone)) throw bad('Enter a valid next of kin phone number');
  const nin = str(b.nin, 'NIN', { max: 11 });
  if (nin && !/^\d{11}$/.test(nin)) throw bad('NIN must be 11 digits');
  const ch = await dssp.choices();
  const course = ch.courses.find((c) => c.value === String(b.dssp_course_id || ''));
  if (!course) throw bad('Choose a course');
  const lt = ch.licenceTypes.find((t) => t.value === String(b.licence_type_id || ''));
  if (!lt) throw bad('Choose a licence type');
  const dup = await db.one(`SELECT 1 FROM external_enrolments WHERE (phone=$1 OR lower(email)=lower($2)) AND status <> 'failed' AND created_at > now() - interval '90 days' LIMIT 1`, [f.phone, f.email]);
  if (dup) throw bad('We already have an enrolment with this phone number or email. Contact the school if you need to change anything.');
  const out = await db.tx(async (c) => {
    // Count the use atomically, so a link limited to 10 uses can never take an 11th.
    const link = await c.one(`UPDATE enrol_links SET uses = uses + 1 WHERE token=$1 AND ${LIVE_LINK} RETURNING id, created_by`, [token]);
    if (!link) {
      const exists = await c.one('SELECT 1 FROM enrol_links WHERE token=$1', [token]);
      throw exists ? new HttpError(410, 'This enrolment link has expired or been switched off. Ask the school for a new one.') : notFound('Enrolment link');
    }
    const details = { gender: f.gender, dob: f.dob, address: f.address, next_of_kin_phone: f.next_of_kin_phone, licence: f.licence, nin };
    const r = await c.one(
      `INSERT INTO external_enrolments (link_id, full_name, phone, email, details, course_id, course_label, licence_type_id, licence_type_label, ip)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [link.id, f.full_name, f.phone, f.email, details, course.value, course.text, lt.value, lt.text, ipOf(req)]);
    await audit.log(req, 'external_enrolment.submitted', 'external_enrolment', r.id, { link_id: link.id, course: course.text }, c);
    return { id: r.id, created_by: link.created_by };
  });
  const s = await getSettings();
  // Enrol on DSSP in the background: the person sees the confirmation straight away.
  later(runEnrolment(out.id).catch((e) => console.error('[extenrol] background enrol failed', e)));
  const mail = require('../mail');
  if (mail.enabled()) {
    later(mail.send({ to: f.email, subject: `Enrolment received — ${s.school.name}`, text: `Hello ${f.full_name},\n\n${CONFIRM(s.school.name)}\n\n${s.school.name}` })
      .catch((e) => console.error('[mail] enrolment email failed', e.message)));
  }
  res.status(201).json({ ok: true, message: CONFIRM(s.school.name), emailed: mail.enabled() });
}));

/** Keep serverless functions alive until background work finishes. */
function later(p) {
  if (process.env.VERCEL) { try { require('@vercel/functions').waitUntil(p); } catch { /* not on Vercel */ } }
  return p;
}

/** Enrol one record on DSSP. Safe to call twice: only one run can hold the record at a time. */
async function runEnrolment(eid, req = null) {
  const e = await db.one(
    `UPDATE external_enrolments SET status='enrolling', attempt_at=now(), dssp_error=NULL
      WHERE id=$1 AND (status IN ('submitted','failed') OR (status='enrolling' AND attempt_at < now() - interval '3 minutes')) RETURNING *`, [eid]);
  if (!e) return null;
  const link = e.link_id ? await db.one('SELECT created_by FROM enrol_links WHERE id=$1', [e.link_id]) : null;
  const tell = async (title, body, kind) => {
    await notify({ roles: ['ceo', 'admin'] }, { title, body, kind, link: '#/enrol-links' });
    if (link?.created_by) {
      const who = await db.one('SELECT role FROM users WHERE id=$1', [link.created_by]);
      if (who && !['ceo', 'admin'].includes(who.role)) await notify({ user: link.created_by }, { title, body, kind, link: '#/enrol-links' });
    }
  };
  try {
    if (!dssp.configured()) throw new dssp.DsspError('The DSSP sign-in is not set up on the server.');
    const st = { ...e.details, phone: e.phone, email: e.email };
    const r = await dssp.enrol(st, { course_id: e.course_id, licence_type_id: e.licence_type_id, nin: e.details?.nin || null });
    await db.query(`UPDATE external_enrolments SET status='enrolled', dssp_trainee_id=$2, already_on_portal=$3, enrolled_at=now() WHERE id=$1`, [eid, r.trainee_id, r.already]);
    await audit.log(req, 'external_enrolment.enrolled', 'external_enrolment', eid, { trainee_id: r.trainee_id, already_on_portal: r.already });
    await tell('Enrolled on DSSP', `${e.full_name} was ${r.already ? 'already on' : 'enrolled on'} DSSP through an enrolment link${r.trainee_id ? ` (trainee ID ${r.trainee_id})` : ''}.`, 'info');
    return { ok: true, trainee_id: r.trainee_id };
  } catch (err) {
    const msg = err instanceof dssp.DsspError ? err.message : 'Something went wrong while enrolling on DSSP.';
    if (!(err instanceof dssp.DsspError)) console.error('[extenrol] enrol error', err);
    await db.query(`UPDATE external_enrolments SET status='failed', dssp_error=$2 WHERE id=$1`, [eid, [msg, ...(err.details || [])].join(' · ').slice(0, 1000)]);
    await audit.log(req, 'external_enrolment.failed', 'external_enrolment', eid, { error: msg, details: err.details || null });
    await tell('DSSP enrolment needs attention', `${e.full_name}'s enrolment from a link could not be completed on DSSP: ${msg} Open Enrolment links to check and retry.`, 'alert');
    return { ok: false, error: msg, details: err.details || [] };
  }
}

// ───── Staff side ─────
router.get('/enrol-links', sharerOnly, h(async (req, res) => {
  const mine = req.user.role === 'ceo' ? '' : 'WHERE l.created_by = $1';
  const links = await db.many(
    `SELECT l.id, l.token, l.label, l.created_at, l.expires_at, l.max_uses, l.uses, l.revoked_at, u.full_name AS created_by_name, l.created_by,
            (l.revoked_at IS NULL AND (l.expires_at IS NULL OR l.expires_at > now()) AND (l.max_uses IS NULL OR l.uses < l.max_uses)) AS live
       FROM enrol_links l JOIN users u ON u.id = l.created_by ${mine} ORDER BY l.created_at DESC LIMIT 200`, req.user.role === 'ceo' ? [] : [req.user.id]);
  // The CEO and admins (who can enrol on DSSP) see every enrolment; other sharers see those from their own links.
  const all = can(req.user, 'dssp.enrol');
  const rows = await db.many(
    `SELECT e.id, e.full_name, e.phone, e.email, e.details, e.course_label, e.licence_type_label, e.status, e.dssp_trainee_id, e.dssp_error,
            e.already_on_portal, e.created_at, e.enrolled_at, l.label AS link_label, u.full_name AS link_owner
       FROM external_enrolments e LEFT JOIN enrol_links l ON l.id = e.link_id LEFT JOIN users u ON u.id = l.created_by
      ${all ? '' : 'WHERE l.created_by = $1'} ORDER BY e.created_at DESC LIMIT 300`, all ? [] : [req.user.id]);
  res.json({ links, enrolments: rows, can_retry: all, dssp_ready: dssp.configured() });
}));

router.post('/enrol-links', sharerOnly, h(async (req, res) => {
  const label = str(req.body.label, 'Label', { max: 80 });
  const days = num(req.body.expires_days, 'Expires after (days)', { int: true, min: 1, max: 365 });
  const maxUses = num(req.body.max_uses, 'Number of uses', { int: true, min: 1, max: 1000 });
  const token = crypto.randomBytes(18).toString('base64url');
  const r = await db.one(
    `INSERT INTO enrol_links (token, label, created_by, expires_at, max_uses) VALUES ($1,$2,$3, CASE WHEN $4::int IS NULL THEN NULL ELSE now() + make_interval(days => $4::int) END, $5) RETURNING id, token`,
    [token, label, req.user.id, days, maxUses]);
  await audit.log(req, 'enrol_link.created', 'enrol_link', r.id, { label, expires_days: days, max_uses: maxUses });
  res.status(201).json(r);
}));

router.post('/enrol-links/:id/revoke', sharerOnly, h(async (req, res) => {
  const lid = id(req.params.id);
  const l = await db.one('SELECT created_by FROM enrol_links WHERE id=$1', [lid]);
  if (!l) throw notFound('Link');
  if (req.user.role !== 'ceo' && l.created_by !== req.user.id) throw forbidden('You can only switch off your own links');
  await db.query('UPDATE enrol_links SET revoked_at=now(), revoked_by=$2 WHERE id=$1 AND revoked_at IS NULL', [lid, req.user.id]);
  await audit.log(req, 'enrol_link.revoked', 'enrol_link', lid, {});
  res.json({ ok: true });
}));

router.post('/external-enrolments/:id/retry', requirePerm('dssp.enrol'), h(async (req, res) => {
  const eid = id(req.params.id);
  const cur = await db.one('SELECT status FROM external_enrolments WHERE id=$1', [eid]);
  if (!cur) throw notFound('Enrolment');
  if (cur.status === 'enrolled') throw bad('Already enrolled on DSSP');
  const r = await runEnrolment(eid, req);
  if (!r) throw bad('This enrolment is already being processed. Wait a minute and refresh.');
  if (!r.ok) return res.status(422).json({ error: r.error, details: r.details });
  res.json(r);
}));

/** Who may share links: the CEO switches it on or off per staff member. */
router.get('/enrol-access', ceoOnly, h(async (_req, res) => {
  res.json(await db.many(`SELECT id, full_name, username, role, can_share_enrol FROM users WHERE role = ANY($1) AND status='active' AND NOT is_test ORDER BY array_position($1, role), full_name`, [SHARER_ROLES]));
}));
router.put('/enrol-access/:id', ceoOnly, h(async (req, res) => {
  const uid = id(req.params.id);
  const allowed = req.body.allowed === true;
  const u = await db.one(`UPDATE users SET can_share_enrol=$2 WHERE id=$1 AND role = ANY($3) AND status='active' RETURNING id, full_name`, [uid, allowed, SHARER_ROLES]);
  if (!u) throw notFound('Staff member');
  await audit.log(req, allowed ? 'enrol_access.granted' : 'enrol_access.removed', 'user', uid, {});
  await notify({ user: uid }, allowed
    ? { title: 'You can now share enrolment links', body: 'The CEO has given you access to create and share DSSP enrolment links. Find them under Enrolment links.', kind: 'info', link: '#/enrol-links' }
    : { title: 'Enrolment link access removed', body: 'The CEO has removed your access to enrolment links.', kind: 'info' });
  res.json({ ok: true });
}));

module.exports = { pub, router, canShare, runEnrolment };
