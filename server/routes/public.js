// Public (no sign-in) endpoints: certificate verification and "apply to enrol" enquiries.
// Everything here is rate limited and returns only the minimum information needed.
const pub = require('express').Router();
const router = require('express').Router();
const { rateLimit, store } = require('../ratelimit');
const db = require('../db');
const audit = require('../audit');
const { requirePerm } = require('../auth');
const { notify, getSettings } = require('../services');
const bcrypt = require('bcryptjs');
const { h, str, id, oneOf, bad, forbidden, notFound, ipOf, date, tempPassword, email: emailOk } = require('../util');
const { studentFields, createStudent } = require('./people');
const { validatePassword } = require('./auth');

const limiter = (name, limit, windowMin, msg) => rateLimit({ windowMs: windowMin * 60_000, limit, standardHeaders: true, legacyHeaders: false, store: store(name), message: { error: msg } });
const verifyLimiter = limiter('verify', 30, 10, 'Too many verification requests. Please wait a few minutes.');
const enquiryLimiter = limiter('enquiry', 5, 60, 'You have sent several applications already. The school will contact you shortly.');

pub.get('/public/verify/:code', verifyLimiter, h(async (req, res) => {
  const code = String(req.params.code || '').toUpperCase();
  if (!/^[A-Z0-9]{6,16}$/.test(code)) throw notFound('Certificate');
  const c = await db.one(
    `SELECT c.certificate_no, c.name_on_certificate, c.status, c.approved_at, c.completed_on, COALESCE(c.course_name, co.name) AS course_name
       FROM certificates c JOIN student_profiles sp ON sp.user_id = c.student_id LEFT JOIN courses co ON co.id = sp.course_id
      WHERE c.verify_code = $1`, [code]);
  const s = await getSettings();
  if (!c || c.status === 'pending') return res.status(404).json({ valid: false, school: s.school.name });
  res.json({
    valid: true, school: s.school.name, certificate_no: c.certificate_no, name: c.name_on_certificate,
    course: c.course_name, issued_on: c.approved_at, completed_on: c.completed_on,
  });
}));

/** Courses shown on the public application form (name/fee/length only). */
pub.get('/public/info', h(async (_req, res) => {
  const s = await getSettings();
  const courses = await db.many(`SELECT id, name, description, fee, sessions_required, duration_days, transmission_mode FROM courses WHERE active ORDER BY duration_days DESC, fee DESC`);
  res.json({ school: s.school, courses });
}));

pub.post('/public/enquiries', enquiryLimiter, h(async (req, res) => {
  const b = req.body || {};
  // Honeypot: real people never see or fill the "website" field; bots do. Pretend success.
  if (b.website) return res.status(201).json({ ok: true });
  // Bots submit instantly; people take a few seconds to fill the form.
  if (Number(b.elapsed_ms) > 0 && Number(b.elapsed_ms) < 2500) return res.status(201).json({ ok: true });
  // The applicant fills in the same form the office uses, so nobody has to type it in again.
  // Licence details are compulsory for everyone, even students not paying for the licence yet.
  const f = studentFields({ ...b, full_name: null, instructor_id: null, start_date: null, notes: null, license_class: null, dssp_ref: null }, { licenceRequired: true });
  if (!f.gender) throw bad('Gender is required');
  if (!f.dob) throw bad('Date of birth is required');
  if (!f.address) throw bad('Contact address is required');
  if (!f.email) throw bad('Email address is required');
  if (!f.next_of_kin_phone) throw bad('Next of kin number is required');
  const phone = str(b.phone, 'Phone', { required: true, max: 30 });
  if (!/^\+?[\d\s()-]{7,20}$/.test(phone)) throw bad('Enter a valid phone number');
  if (f.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email)) throw bad('Enter a valid email address');
  if (!f.course_id) throw bad('Choose a course');
  const course = await db.one('SELECT * FROM courses WHERE id=$1 AND active', [f.course_id]);
  if (!course) throw bad('Choose a course from the list');
  const transmission = course.transmission_mode === 'both' ? 'both' : oneOf(b.transmission, 'Transmission', ['automatic', 'manual'], { required: true });
  const username = str(b.username, 'Username', { required: true, min: 3, max: 40 }).toLowerCase();
  if (!/^[a-z0-9._-]+$/.test(username)) throw bad('Username may only contain letters, numbers, dot, dash and underscore');
  if (/^mds\d/.test(username)) throw bad('Choose a different username');
  validatePassword(String(b.password || ''));
  const preferred = b.preferred ? oneOf(b.preferred, 'Preferred time', ['morning', 'afternoon', 'weekend', 'any']) : null;
  const message = str(b.message, 'Message', { max: 600 });
  const ip = ipOf(req);
  const dup = await db.one(`SELECT 1 FROM enquiries WHERE phone=$1 AND status IN ('new','contacted') AND created_at > now() - interval '1 day'`, [phone]);
  if (dup) return res.status(201).json({ ok: true }); // already received today
  const taken = await db.one(`SELECT 1 FROM users WHERE lower(username)=$1 UNION ALL SELECT 1 FROM enquiries WHERE lower(username)=$1 AND status IN ('new','contacted') LIMIT 1`, [username]);
  if (taken) throw bad('That username is taken. Please choose another.');
  const details = { certificate_name: f.certificate_name, gender: f.gender, dob: f.dob, address: f.address, next_of_kin: f.next_of_kin, next_of_kin_phone: f.next_of_kin_phone, licence: f.licence };
  const hash = await bcrypt.hash(String(b.password), 11);
  const r = await db.one(
    `INSERT INTO enquiries (full_name, phone, email, course_id, preferred, message, ip, details, username, password_hash, transmission)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
    [f.full_name, phone, f.email, f.course_id, preferred, message, ip, details, username, hash, transmission]);
  await notify({ roles: ['ceo', 'admin', 'receptionist'] }, { title: 'New student registration', body: `${f.full_name} registered online for ${course.name}. Assign an instructor and approve.`, kind: 'info', link: '#/enquiries' });
  res.status(201).json({ ok: true, id: r.id });
}));

// ───── Staff side ─────
router.get('/enquiries', requirePerm('enquiries.manage'), h(async (req, res) => {
  const status = req.query.status ? oneOf(req.query.status, 'Status', ['new', 'contacted', 'converted', 'closed']) : null;
  res.json(await db.many(
    `SELECT e.id, e.full_name, e.phone, e.email, e.course_id, co.name AS course_name, co.transmission_mode, e.details, e.username, e.transmission,
            (e.password_hash IS NOT NULL) AS self_registered, e.preferred, e.message, e.status, e.created_at, e.updated_at,
            e.student_id, u.full_name AS handled_by_name
       FROM enquiries e LEFT JOIN courses co ON co.id = e.course_id LEFT JOIN users u ON u.id = e.handled_by
      WHERE ($1::text IS NULL OR e.status = $1) ORDER BY (e.status = 'new') DESC, e.created_at DESC LIMIT 300`, [status]));
}));

router.post('/enquiries/:id/status', requirePerm('enquiries.manage'), h(async (req, res) => {
  const eid = id(req.params.id);
  const status = oneOf(req.body.status, 'Status', ['new', 'contacted', 'converted', 'closed'], { required: true });
  const student_id = req.body.student_id ? id(req.body.student_id) : null;
  const r = await db.one(`UPDATE enquiries SET status=$2, handled_by=$3, student_id=COALESCE($4, student_id), updated_at=now() WHERE id=$1 RETURNING id`,
    [eid, status, req.user.id, student_id]);
  if (!r) throw notFound('Enquiry');
  await audit.log(req, `enquiry.${status}`, 'enquiry', eid, { student_id });
  res.json({ ok: true });
}));

/** The CEO or an admin corrects what a student typed on their registration before it is approved (username and password stay the student's). */
router.put('/enquiries/:id', requirePerm('enquiries.manage'), h(async (req, res) => {
  if (!['ceo', 'admin'].includes(req.user.role)) throw forbidden('Only the CEO or an admin can edit a registration');
  const eid = id(req.params.id);
  const b = req.body || {};
  const f = studentFields({ ...b, full_name: null, instructor_id: null, start_date: null, notes: null, license_class: null, dssp_ref: null }, { licenceRequired: true });
  if (!f.gender) throw bad('Gender is required');
  if (!f.dob) throw bad('Date of birth is required');
  if (!f.address) throw bad('Contact address is required');
  if (!f.email) throw bad('Email address is required');
  if (!f.next_of_kin_phone) throw bad('Next of kin number is required');
  const phone = str(b.phone, 'Phone', { required: true, max: 30 });
  if (!/^\+?[\d\s()-]{7,20}$/.test(phone)) throw bad('Enter a valid phone number');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email)) throw bad('Enter a valid email address');
  if (!f.course_id) throw bad('Choose a course');
  const course = await db.one('SELECT * FROM courses WHERE id=$1 AND active', [f.course_id]);
  if (!course) throw bad('Choose a course from the list');
  const transmission = course.transmission_mode === 'both' ? 'both' : oneOf(b.transmission, 'Transmission', ['automatic', 'manual'], { required: true });
  const preferred = b.preferred ? oneOf(b.preferred, 'Preferred time', ['morning', 'afternoon', 'weekend', 'any']) : null;
  await db.tx(async (c) => {
    const e = await c.one('SELECT * FROM enquiries WHERE id=$1 FOR UPDATE', [eid]);
    if (!e) throw notFound('Registration');
    if (!['new', 'contacted'].includes(e.status)) throw bad('This registration has already been handled. Edit the student instead.');
    const details = { ...(e.details || {}), certificate_name: f.certificate_name, gender: f.gender, dob: f.dob, address: f.address, next_of_kin: f.next_of_kin ?? e.details?.next_of_kin ?? null, next_of_kin_phone: f.next_of_kin_phone, licence: f.licence };
    await c.query('UPDATE enquiries SET full_name=$2, phone=$3, email=$4, course_id=$5, transmission=$6, preferred=COALESCE($7, preferred), details=$8, updated_at=now() WHERE id=$1',
      [eid, f.full_name, phone, f.email, f.course_id, transmission, preferred, details]);
    const before = { full_name: e.full_name, phone: e.phone, email: e.email, course_id: e.course_id, transmission: e.transmission, ...(e.details || {}), ...(e.details?.licence || {}) };
    const after = { full_name: f.full_name, phone, email: f.email, course_id: f.course_id, transmission, ...details, ...(f.licence || {}) };
    const changed = {};
    for (const k of Object.keys(after)) if (k !== 'licence' && String(after[k] ?? '') !== String(before[k] ?? '')) changed[k] = { from: before[k] ?? null, to: after[k] ?? null };
    await audit.log(req, 'enquiry.edited', 'enquiry', eid, changed, c);
  });
  res.json({ ok: true });
}));

/** Approve an online registration: the account is created from what the student filled in. Staff only add the instructor. */
router.post('/enquiries/:id/approve', requirePerm('students.manage'), h(async (req, res) => {
  const eid = id(req.params.id);
  const b = req.body || {};
  const out = await db.tx(async (c) => {
    const e = await c.one(`SELECT * FROM enquiries WHERE id=$1 FOR UPDATE`, [eid]);
    if (!e) throw notFound('Application');
    if (!['new', 'contacted'].includes(e.status)) throw bad('This application has already been handled');
    const f = studentFields({
      ...(e.details || {}), ...(e.details?.licence || {}), full_name: e.full_name, phone: e.phone, email: e.email,
      course_id: b.course_id || e.course_id, transmission: b.transmission || e.transmission,
      instructor_id: b.instructor_id || null, start_date: b.start_date || null, notes: e.message || null,
    });
    if (!f.course_id) throw bad('Choose a course');
    const pw = e.password_hash ? null : tempPassword(); // older enquiries had no password: issue a temporary one
    const hash = e.password_hash || await bcrypt.hash(pw, 11);
    const st = await createStudent(c, req, f, { hash, username: e.password_hash ? e.username : null });
    // Optional discount on the course the student chose (only the CEO or staff the CEO allows).
    if (b.discount_amount !== undefined && b.discount_amount !== null && String(b.discount_amount).trim() !== '' && Number(b.discount_amount) !== 0) {
      await require('../discounts').addDiscount(c, req, { student_id: st.id, amount: b.discount_amount, applies_to: 'training', reason: b.discount_reason });
    }
    await c.query(`UPDATE enquiries SET status='converted', handled_by=$2, student_id=$3, password_hash=NULL, updated_at=now() WHERE id=$1`, [eid, req.user.id, st.id]);
    await audit.log(req, 'enquiry.approved', 'enquiry', eid, { student_id: st.id }, c);
    return { ...st, temp_password: pw, email: e.email, full_name: e.full_name, self_registered: !!e.password_hash };
  });
  // Also email the student when email is set up (best effort; the in-app pop-up is the main notice).
  const mail = require('../mail');
  if (out.self_registered && out.email && mail.enabled()) {
    const s = await getSettings();
    const sending = mail.send({
      to: out.email, subject: `Your registration at ${s.school.name} is approved`,
      text: `Hello ${out.full_name},\n\nYour registration has been approved. Sign in with your username "${out.username}" and the password you chose.\nYour student ID is ${out.student_code}; use it as the narration when you pay.\n\n${s.school.name}`,
    }).catch((err) => console.error('[mail] approval email failed', err.message));
    if (process.env.VERCEL) { try { require('@vercel/functions').waitUntil(sending); } catch { /* not on Vercel */ } }
  }
  const { email: _e, full_name: _n, ...body } = out;
  res.status(201).json(body);
}));

module.exports = { pub, router };
