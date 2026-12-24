// Public (no sign-in) endpoints: certificate verification and "apply to enrol" enquiries.
// Everything here is rate limited and returns only the minimum information needed.
const pub = require('express').Router();
const router = require('express').Router();
const { rateLimit, store } = require('../ratelimit');
const db = require('../db');
const audit = require('../audit');
const { requirePerm } = require('../auth');
const { notify, getSettings } = require('../services');
const { h, str, id, oneOf, bad, notFound, ipOf, email: emailOk } = require('../util');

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
  const courses = await db.many(`SELECT id, name, description, fee, sessions_required, duration_days FROM courses WHERE active ORDER BY fee DESC`);
  res.json({ school: s.school, courses });
}));

pub.post('/public/enquiries', enquiryLimiter, h(async (req, res) => {
  const b = req.body || {};
  // Honeypot: real people never see or fill the "website" field; bots do. Pretend success.
  if (b.website) return res.status(201).json({ ok: true });
  // Bots submit instantly; people take a few seconds to fill the form.
  if (Number(b.elapsed_ms) > 0 && Number(b.elapsed_ms) < 2500) return res.status(201).json({ ok: true });
  const full_name = str(b.full_name, 'Full name', { required: true, min: 3, max: 120 });
  const phone = str(b.phone, 'Phone', { required: true, max: 30 });
  if (!/^\+?[\d\s()-]{7,20}$/.test(phone)) throw bad('Enter a valid phone number');
  const email = emailOk(b.email, 'Email');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw bad('Enter a valid email address');
  const course_id = b.course_id ? id(b.course_id, 'Course') : null;
  if (course_id && !(await db.one('SELECT 1 FROM courses WHERE id=$1 AND active', [course_id]))) throw bad('Choose a course from the list');
  const preferred = b.preferred ? oneOf(b.preferred, 'Preferred time', ['morning', 'afternoon', 'weekend', 'any']) : null;
  const message = str(b.message, 'Message', { max: 600 });
  const ip = ipOf(req);
  const dup = await db.one(`SELECT 1 FROM enquiries WHERE phone=$1 AND created_at > now() - interval '1 day'`, [phone]);
  if (dup) return res.status(201).json({ ok: true }); // already received today
  const r = await db.one(
    `INSERT INTO enquiries (full_name, phone, email, course_id, preferred, message, ip) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [full_name, phone, email, course_id, preferred, message, ip]);
  await notify({ roles: ['receptionist', 'admin'] }, { title: 'New enrolment enquiry', body: `${full_name} (${phone}) applied online.`, kind: 'info', link: '#/students?tab=enquiries' });
  res.status(201).json({ ok: true, id: r.id });
}));

// ───── Staff side ─────
router.get('/enquiries', requirePerm('enquiries.manage'), h(async (req, res) => {
  const status = req.query.status ? oneOf(req.query.status, 'Status', ['new', 'contacted', 'converted', 'closed']) : null;
  res.json(await db.many(
    `SELECT e.id, e.full_name, e.phone, e.email, e.course_id, co.name AS course_name, e.preferred, e.message, e.status, e.created_at, e.updated_at,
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

module.exports = { pub, router };
