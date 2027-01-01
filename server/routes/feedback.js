// Staff daily reports (what they achieved, how the day went) and student reviews. The CEO reads both.
const router = require('express').Router();
const db = require('../db');
const audit = require('../audit');
const { requirePerm, can, AVATAR_SQL } = require('../auth');
const { notify } = require('../services');
const { h, str, num, oneOf, date, bad, HttpError } = require('../util');

const REPORTERS = ['admin', 'receptionist', 'instructor'];
const ABOUT = ['school', 'instructor', 'lessons', 'vehicle', 'office', 'app'];
const MAX_REVIEWS_PER_DAY = 10;
const PAGE = 50;

const lagosDays = () => db.one(`SELECT d AS today, d - 1 AS yesterday FROM (SELECT (now() AT TIME ZONE $1)::date AS d) t`, [db.TZ]);

// ───────────────────────── Daily reports ─────────────────────────
/** The signed-in staff member's own daily reports, newest first. */
router.get('/daily-reports/mine', requirePerm('dailyreport.write'), h(async (req, res) => {
  const [days, reports] = await Promise.all([lagosDays(),
    db.many(`SELECT id, day, mood, achievements, challenges, plans, created_at, updated_at FROM staff_reports WHERE user_id=$1 ORDER BY day DESC LIMIT 60`, [req.user.id])]);
  res.json({ ...days, reports });
}));
/** Send or correct a daily report. Only today's and yesterday's can be written, so older ones stay as they were sent. */
router.post('/daily-reports', requirePerm('dailyreport.write'), h(async (req, res) => {
  const { today, yesterday } = await lagosDays();
  const day = date(req.body.day, 'Day') || today;
  if (day !== today && day !== yesterday) throw bad("You can only write today's or yesterday's report");
  const f = {
    mood: num(req.body.mood, 'How your day was', { required: true, int: true, min: 1, max: 5 }),
    achievements: str(req.body.achievements, 'What you achieved', { required: true, max: 3000 }),
    challenges: str(req.body.challenges, 'Challenges', { max: 2000 }),
    plans: str(req.body.plans, 'Plan for the next day', { max: 2000 }),
  };
  const r = await db.one(
    `INSERT INTO staff_reports (user_id, day, mood, achievements, challenges, plans) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (user_id, day) DO UPDATE SET mood=EXCLUDED.mood, achievements=EXCLUDED.achievements, challenges=EXCLUDED.challenges, plans=EXCLUDED.plans, updated_at=now()
     RETURNING id, day, (xmax = 0) AS created`, [req.user.id, day, f.mood, f.achievements, f.challenges, f.plans]);
  await audit.log(req, r.created ? 'daily_report.sent' : 'daily_report.updated', 'staff_report', r.id, { day });
  // The CEO is told once per report, not again for each correction.
  if (r.created) {
    await notify({ role: 'ceo' }, { title: 'Daily report', body: `${req.user.full_name} sent a report for ${day === today ? 'today' : 'yesterday'}.`, link: `#/daily-reports?day=${day}`, by: req.user.id });
  }
  res.status(r.created ? 201 : 200).json(r);
}));
/** Every staff member's report for one day, and who has not sent one. */
router.get('/daily-reports', requirePerm('dailyreport.view'), h(async (req, res) => {
  const { today } = await lagosDays();
  const day = date(req.query.day, 'Day') || today;
  const staff = await db.many(
    `SELECT u.id AS user_id, u.full_name, u.role, ${AVATAR_SQL('u')}, a.clock_in, a.clock_out,
            r.id, r.mood, r.achievements, r.challenges, r.plans, r.created_at, r.updated_at
       FROM users u
       LEFT JOIN staff_reports r ON r.user_id=u.id AND r.day=$1
       LEFT JOIN staff_attendance a ON a.user_id=u.id AND a.day=$1
      WHERE NOT u.is_test AND (r.id IS NOT NULL
            OR (u.role = ANY($2) AND u.status='active' AND (u.created_at AT TIME ZONE $3)::date <= $1::date))
      ORDER BY r.created_at DESC NULLS LAST, u.full_name`, [day, REPORTERS, db.TZ]);
  res.json({ day, today, reports: staff.filter((s) => s.id), missing: staff.filter((s) => !s.id) });
}));

// ───────────────────────── Student reviews ─────────────────────────
/** A student's own reviews, or (CEO) everyone's with the overall rating. */
router.get('/reviews', h(async (req, res) => {
  if (req.user.role === 'student') {
    const [reviews, me] = await Promise.all([
      db.many(`SELECT r.id, r.about, r.rating, r.comment, r.created_at, i.full_name AS instructor_name
                 FROM student_reviews r LEFT JOIN users i ON i.id=r.instructor_id WHERE r.student_id=$1 ORDER BY r.id DESC LIMIT 100`, [req.user.id]),
      db.one(`SELECT i.full_name AS instructor_name FROM student_profiles sp JOIN users i ON i.id=sp.instructor_id WHERE sp.user_id=$1`, [req.user.id]),
    ]);
    return res.json({ reviews, instructor_name: me?.instructor_name || null });
  }
  if (!can(req.user, 'reviews.view')) throw new HttpError(403, 'You do not have permission to do that');
  const about = oneOf(req.query.about, 'About', ABOUT);
  const before = num(req.query.before, 'before', { int: true, min: 1, max: 2147483647 });
  const [rows, summary] = await Promise.all([
    db.many(
      `SELECT r.id, r.about, r.rating, r.comment, r.created_at, r.student_id, s.full_name, s.status AS student_status, ${AVATAR_SQL('s')}, i.full_name AS instructor_name
         FROM student_reviews r JOIN users s ON s.id=r.student_id LEFT JOIN users i ON i.id=r.instructor_id
        WHERE NOT s.is_test AND ($1::text IS NULL OR r.about=$1) AND ($2::int IS NULL OR r.id < $2)
        ORDER BY r.id DESC LIMIT ${PAGE + 1}`, [about, before]),
    db.many(`SELECT r.about, r.rating, count(*)::int AS n FROM student_reviews r JOIN users s ON s.id=r.student_id WHERE NOT s.is_test GROUP BY 1, 2`),
  ]);
  res.json({ reviews: rows.slice(0, PAGE), more: rows.length > PAGE, summary });
}));
/** A student leaves a review, at any time. */
router.post('/reviews', requirePerm('reviews.write'), h(async (req, res) => {
  const about = oneOf(req.body.about, 'What the review is about', ABOUT, { required: true });
  const rating = num(req.body.rating, 'Rating', { required: true, int: true, min: 1, max: 5 });
  const comment = str(req.body.comment, 'Your review', { required: true, min: 3, max: 2000 });
  const recent = await db.one(`SELECT count(*)::int AS n FROM student_reviews WHERE student_id=$1 AND created_at > now() - interval '24 hours'`, [req.user.id]);
  if (recent.n >= MAX_REVIEWS_PER_DAY) throw new HttpError(429, `You have sent ${MAX_REVIEWS_PER_DAY} reviews in the last day. Please try again tomorrow.`);
  let instructorId = null;
  if (about === 'instructor') {
    instructorId = (await db.one('SELECT instructor_id FROM student_profiles WHERE user_id=$1', [req.user.id]))?.instructor_id;
    if (!instructorId) throw bad("You don't have an instructor yet. Choose something else to review.");
  }
  const r = await db.one(`INSERT INTO student_reviews (student_id, about, instructor_id, rating, comment) VALUES ($1,$2,$3,$4,$5) RETURNING id, created_at`,
    [req.user.id, about, instructorId, rating, comment]);
  await audit.log(req, 'review.sent', 'student_review', r.id, { about, rating });
  if (!req.user.is_test) {
    await notify({ role: 'ceo' }, { title: 'New student review', body: `${req.user.full_name} left a ${rating}-star review.`, kind: rating <= 2 ? 'alert' : 'info', link: '#/reviews', by: req.user.id });
  }
  res.status(201).json(r);
}));

module.exports = { router };
