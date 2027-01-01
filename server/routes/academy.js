const router = require('express').Router();
const db = require('../db');
const audit = require('../audit');
const pdf = require('../pdf');
const { requirePerm, can, ROLES } = require('../auth');
const { notify, getSettings, studentSummaries, eligibility } = require('../services');
const { h, str, num, oneOf, id, bad, forbidden, notFound } = require('../util');
const { assertStudentAccess } = require('./people');
const certs = require('../certs');
const qparse = require('../qparse');
const { rateLimit, store } = require('../ratelimit');
// Reading a PDF is heavy work for the server: a few per person per 10 minutes is plenty.
const parseLimiter = rateLimit({ windowMs: 10 * 60_000, limit: 20, standardHeaders: true, legacyHeaders: false, store: store('qparse'),
  keyGenerator: (req) => 'u' + req.user.id, message: { error: 'Too many PDF imports. Please wait a few minutes.' } });

// ═════════════════════════ CBT ═════════════════════════
function questionFields(b) {
  const options = (Array.isArray(b.options) ? b.options : []).map((o) => String(o || '').trim()).filter(Boolean);
  if (options.length < 2 || options.length > 6) throw bad('Provide between 2 and 6 options');
  if (options.some((o) => o.length > 300)) throw bad('An option is too long');
  const answer_index = num(b.answer_index, 'Correct answer', { required: true, int: true, min: 0, max: options.length - 1 });
  return {
    category: str(b.category, 'Category', { max: 60 }) || 'General',
    question: str(b.question, 'Question', { required: true, max: 1000 }),
    options, answer_index,
    explanation: str(b.explanation, 'Explanation', { max: 1000 }),
  };
}

router.get('/cbt/questions', requirePerm('cbt.manage'), h(async (req, res) => {
  res.json(await db.many(
    `SELECT q.*, (SELECT count(*) FROM cbt_attempts a WHERE q.id = ANY(a.question_ids)) AS times_used
       FROM cbt_questions q ORDER BY q.category, q.id DESC`));
}));
router.get('/cbt/categories', requirePerm('cbt.manage'), h(async (req, res) => {
  res.json((await db.many(`SELECT category, count(*) AS n FROM cbt_questions WHERE active GROUP BY category ORDER BY category`)));
}));
router.post('/cbt/questions', requirePerm('cbt.manage'), h(async (req, res) => {
  const f = questionFields(req.body);
  const r = await db.one(`INSERT INTO cbt_questions (category, question, options, answer_index, explanation, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [f.category, f.question, JSON.stringify(f.options), f.answer_index, f.explanation, req.user.id]);
  await audit.log(req, 'cbt.question_created', 'cbt_question', r.id, { category: f.category });
  res.status(201).json(r);
}));
// Read questions out of an uploaded PDF (question paper, handbook, exported bank). Nothing is saved:
// the questions come back for review and go in through /cbt/questions/import.
router.post('/cbt/questions/parse-pdf', requirePerm('cbt.manage'), parseLimiter, h(async (req, res) => {
  const m = /^data:application\/pdf;base64,([A-Za-z0-9+/=\s]+)$/.exec(String(req.body.data || ''));
  if (!m) throw bad('Please choose a PDF file');
  const buf = Buffer.from(m[1], 'base64');
  if (buf.length > 3.5 * 1024 * 1024) throw bad('PDF is larger than 3.5 MB');
  if (buf.subarray(0, 5).toString() !== '%PDF-') throw bad('That file is not a valid PDF');
  let pages;
  try { pages = await qparse.pdfPages(buf); } catch { throw bad('Could not read that PDF. If it is a scanned image, the text cannot be extracted.'); }
  if (!pages.join('').trim()) throw bad('No text found in that PDF. Scanned (photo) PDFs cannot be read; use a typed PDF.');
  const category = str(req.body.category, 'Category', { max: 60 }) || 'General';
  const { items, skipped } = qparse.parsePages(pages, { category });
  res.json({ items: items.slice(0, 500), skipped: skipped.slice(0, 50), skipped_count: skipped.length, pages: pages.length });
}));
router.post('/cbt/questions/import', requirePerm('cbt.manage'), h(async (req, res) => {
  const items = Array.isArray(req.body.items) ? req.body.items : [];
  if (!items.length || items.length > 500) throw bad('Provide between 1 and 500 questions');
  const parsed = items.map((it, i) => {
    try { return questionFields(it); } catch (e) { throw bad(`Row ${i + 1}: ${e.message}`); }
  });
  await db.tx(async (c) => {
    // one statement for the whole batch (a round trip per row is slow over a long-distance link)
    await c.query(`INSERT INTO cbt_questions (category, question, options, answer_index, explanation, created_by)
      SELECT x.category, x.question, x.options, x.answer_index, x.explanation, $2
        FROM jsonb_to_recordset($1::jsonb) AS x(category text, question text, options jsonb, answer_index int, explanation text, ord int)
       ORDER BY x.ord`,
      [JSON.stringify(parsed.map((f, ord) => ({ ...f, ord }))), req.user.id]);
    await audit.log(req, 'cbt.questions_imported', 'cbt_question', null, { count: parsed.length }, c);
  });
  res.json({ imported: parsed.length });
}));
router.put('/cbt/questions/:id', requirePerm('cbt.manage'), h(async (req, res) => {
  const qid = id(req.params.id);
  const f = questionFields(req.body);
  await db.query(`UPDATE cbt_questions SET category=$2, question=$3, options=$4, answer_index=$5, explanation=$6, active=$7 WHERE id=$1`,
    [qid, f.category, f.question, JSON.stringify(f.options), f.answer_index, f.explanation, req.body.active !== false]);
  await audit.log(req, 'cbt.question_updated', 'cbt_question', qid, {});
  res.json({ ok: true });
}));

function examFields(b) {
  const cats = Array.isArray(b.categories) ? b.categories.map(String).filter(Boolean) : [];
  return {
    title: str(b.title, 'Title', { required: true, max: 120 }),
    description: str(b.description, 'Description', { max: 500 }),
    question_count: num(b.question_count, 'Number of questions', { required: true, int: true, min: 1, max: 200 }),
    duration_min: num(b.duration_min, 'Duration', { required: true, int: true, min: 1, max: 240 }),
    pass_mark: num(b.pass_mark, 'Pass mark', { required: true, int: true, min: 1, max: 100 }),
    max_attempts: num(b.max_attempts, 'Max attempts', { required: true, int: true, min: 1, max: 20 }),
    categories: cats.length ? cats : null,
    is_final: !!b.is_final,
    active: b.active !== false,
  };
}
router.get('/cbt/exams', h(async (req, res) => {
  const student = req.user.role === 'student';
  res.json(await db.many(
    `SELECT e.*,
            (SELECT count(*) FROM cbt_questions q WHERE q.active AND (e.categories IS NULL OR q.category = ANY(e.categories))) AS available_questions,
            (SELECT count(*) FROM cbt_attempts a WHERE a.exam_id=e.id ${student ? 'AND a.student_id=$1' : 'AND $1::int IS NOT NULL'}) AS attempts,
            (SELECT max(percent) FROM cbt_attempts a WHERE a.exam_id=e.id AND a.submitted_at IS NOT NULL ${student ? 'AND a.student_id=$1' : ''}) AS best,
            (SELECT a.id FROM cbt_attempts a WHERE a.exam_id=e.id AND a.submitted_at IS NULL AND a.deadline_at > now() ${student ? 'AND a.student_id=$1' : 'AND false'} LIMIT 1) AS in_progress
       FROM cbt_exams e ${student ? 'WHERE e.active' : ''} ORDER BY e.active DESC, e.id DESC`, [req.user.id]));
}));
router.post('/cbt/exams', requirePerm('cbt.manage'), h(async (req, res) => {
  const f = examFields(req.body);
  const r = await db.one(
    `INSERT INTO cbt_exams (title, description, question_count, duration_min, pass_mark, max_attempts, categories, is_final, active, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    [f.title, f.description, f.question_count, f.duration_min, f.pass_mark, f.max_attempts, f.categories, f.is_final, f.active, req.user.id]);
  await audit.log(req, 'cbt.exam_created', 'cbt_exam', r.id, f);
  if (f.active) await notify({ role: 'student' }, { title: 'New CBT exam available', body: `${f.title} — ${f.question_count} questions, ${f.duration_min} minutes.`, kind: 'exam', link: '#/cbt', by: req.user.id });
  res.status(201).json(r);
}));
router.put('/cbt/exams/:id', requirePerm('cbt.manage'), h(async (req, res) => {
  const eid = id(req.params.id);
  const f = examFields(req.body);
  await db.query(`UPDATE cbt_exams SET title=$2, description=$3, question_count=$4, duration_min=$5, pass_mark=$6, max_attempts=$7, categories=$8, is_final=$9, active=$10 WHERE id=$1`,
    [eid, f.title, f.description, f.question_count, f.duration_min, f.pass_mark, f.max_attempts, f.categories, f.is_final, f.active]);
  await audit.log(req, 'cbt.exam_updated', 'cbt_exam', eid, f);
  res.json({ ok: true });
}));

async function grade(c, attemptId) {
  const a = await c.one(`SELECT a.*, e.pass_mark, e.title, e.is_final FROM cbt_attempts a JOIN cbt_exams e ON e.id=a.exam_id WHERE a.id=$1 FOR UPDATE OF a`, [attemptId]);
  if (!a || a.submitted_at) return a;
  const qs = await c.many(`SELECT id, answer_index FROM cbt_questions WHERE id = ANY($1)`, [a.question_ids]);
  const key = Object.fromEntries(qs.map((q) => [q.id, q.answer_index]));
  let score = 0;
  for (const qid of a.question_ids) if (a.answers[qid] !== undefined && Number(a.answers[qid]) === key[qid]) score++;
  const total = a.question_ids.length;
  const percent = Math.round((score / total) * 10000) / 100;
  const passed = percent >= a.pass_mark;
  await c.query(`UPDATE cbt_attempts SET submitted_at=LEAST(now(), deadline_at + interval '30 seconds'), score=$2, total=$3, percent=$4, passed=$5 WHERE id=$1`,
    [attemptId, score, total, percent, passed]);
  await notify({ user: a.student_id }, { title: passed ? 'CBT passed' : 'CBT result', body: `${a.title}: ${score}/${total} (${percent}%) — ${passed ? 'PASS' : 'not yet a pass. Keep practising!'}`, kind: 'exam', link: `#/cbt/attempt/${attemptId}` }, c);
  if (passed && a.is_final) await notify({ roles: ['admin', 'ceo'] }, { title: 'Final CBT passed', body: `A student passed ${a.title} with ${percent}%.`, kind: 'exam', link: `#/students/${a.student_id}` }, c);
  return { ...a, score, total, percent, passed };
}

/** Grade any attempt whose time has run out (called lazily). */
async function sweepExpired(studentId) {
  const rows = await db.many(`SELECT id FROM cbt_attempts WHERE student_id=$1 AND submitted_at IS NULL AND deadline_at < now()`, [studentId]);
  for (const r of rows) await db.tx((c) => grade(c, r.id));
}

router.post('/cbt/exams/:id/start', h(async (req, res) => {
  if (req.user.role !== 'student') throw forbidden('Only students can sit exams');
  const eid = id(req.params.id);
  await sweepExpired(req.user.id);
  const out = await db.tx(async (c) => {
    await c.query('SELECT pg_advisory_xact_lock($1, $2)', [eid, req.user.id]); // starting twice at once must not give two attempts
    const e = await c.one(`SELECT * FROM cbt_exams WHERE id=$1 AND active`, [eid]);
    if (!e) throw notFound('Exam');
    const open = await c.one(`SELECT id FROM cbt_attempts WHERE exam_id=$1 AND student_id=$2 AND submitted_at IS NULL`, [eid, req.user.id]);
    if (open) return { id: open.id };
    const used = (await c.one(`SELECT count(*) AS n FROM cbt_attempts WHERE exam_id=$1 AND student_id=$2`, [eid, req.user.id])).n;
    if (used >= e.max_attempts) throw bad(`You have used all ${e.max_attempts} attempts for this exam. Ask the office if you need another.`);
    const qs = await c.many(`SELECT id FROM cbt_questions WHERE active AND ($1::text[] IS NULL OR category = ANY($1)) ORDER BY random() LIMIT $2`,
      [e.categories, e.question_count]);
    if (qs.length < Math.min(e.question_count, 1)) throw bad('This exam has no questions yet');
    const a = await c.one(
      `INSERT INTO cbt_attempts (exam_id, student_id, question_ids, deadline_at) VALUES ($1,$2,$3, now() + make_interval(mins => $4)) RETURNING id`,
      [eid, req.user.id, qs.map((q) => q.id), e.duration_min]);
    await audit.log(req, 'cbt.attempt_started', 'cbt_attempt', a.id, { exam_id: eid }, c);
    return a;
  });
  res.json(out);
}));

router.get('/cbt/attempts/:id', h(async (req, res) => {
  const aid = id(req.params.id);
  let a = await db.one(`SELECT a.*, e.title, e.pass_mark, e.duration_min, u.full_name AS student_name FROM cbt_attempts a
                          JOIN cbt_exams e ON e.id=a.exam_id JOIN users u ON u.id=a.student_id WHERE a.id=$1`, [aid]);
  if (!a) throw notFound('Attempt');
  if (a.student_id !== req.user.id && !can(req.user, 'cbt.results')) throw forbidden();
  if (req.user.role === 'instructor') await assertStudentAccess(req.user, a.student_id); // only their own students
  if (!a.submitted_at && new Date(a.deadline_at) < new Date()) {
    await db.tx((c) => grade(c, aid));
    a = { ...a, ...(await db.one('SELECT submitted_at, score, total, percent, passed FROM cbt_attempts WHERE id=$1', [aid])) };
    if (a.passed) await certs.autoIssue(a.student_id);
  }
  const qs = await db.many(`SELECT id, category, question, options, answer_index, explanation FROM cbt_questions WHERE id = ANY($1)`, [a.question_ids]);
  const byId = Object.fromEntries(qs.map((q) => [q.id, q]));
  const done = !!a.submitted_at;
  const questions = a.question_ids.map((qid) => {
    const q = byId[qid];
    if (!q) return null;
    const base = { id: q.id, category: q.category, question: q.question, options: q.options, chosen: a.answers[qid] ?? null };
    return done ? { ...base, answer_index: q.answer_index, explanation: q.explanation } : base;
  }).filter(Boolean);
  res.json({
    id: a.id, exam_id: a.exam_id, title: a.title, pass_mark: a.pass_mark, student_name: a.student_name,
    started_at: a.started_at, deadline_at: a.deadline_at, submitted_at: a.submitted_at,
    remaining_sec: done ? 0 : Math.max(0, Math.floor((new Date(a.deadline_at) - Date.now()) / 1000)),
    score: a.score, total: a.total, percent: a.percent, passed: a.passed, questions,
  });
}));

router.post('/cbt/attempts/:id/answer', h(async (req, res) => {
  const aid = id(req.params.id);
  const qid = id(req.body.question_id, 'Question');
  const choice = num(req.body.choice, 'Choice', { required: true, int: true, min: 0, max: 5 });
  const r = await db.one(
    `UPDATE cbt_attempts SET answers = answers || jsonb_build_object($5::text, $4::int)
      WHERE id=$1 AND student_id=$2 AND submitted_at IS NULL AND now() < deadline_at + interval '15 seconds' AND $3::int = ANY(question_ids)
      RETURNING id`, [aid, req.user.id, qid, choice, String(qid)]);
  if (!r) throw bad('Time is up or this exam was already submitted');
  res.json({ ok: true });
}));

router.post('/cbt/attempts/:id/submit', h(async (req, res) => {
  const aid = id(req.params.id);
  const a = await db.one(`SELECT student_id FROM cbt_attempts WHERE id=$1`, [aid]);
  if (!a || a.student_id !== req.user.id) throw notFound('Attempt');
  const g = await db.tx((c) => grade(c, aid));
  await audit.log(req, 'cbt.attempt_submitted', 'cbt_attempt', aid, { score: g.score, percent: g.percent, passed: g.passed });
  if (g.passed) await certs.autoIssue(a.student_id);
  res.json({ ok: true });
}));

router.get('/cbt/results', requirePerm('cbt.results'), h(async (req, res) => {
  const instr = req.user.role === 'instructor';
  res.json(await db.many(
    `SELECT a.id, a.exam_id, e.title, a.student_id, u.full_name AS student_name, sp.student_code, a.started_at, a.submitted_at,
            a.score, a.total, a.percent, a.passed
       FROM cbt_attempts a JOIN cbt_exams e ON e.id=a.exam_id JOIN users u ON u.id=a.student_id JOIN student_profiles sp ON sp.user_id=a.student_id
      WHERE ($1::int IS NULL OR sp.instructor_id = $1)
      ORDER BY a.started_at DESC LIMIT 500`, [instr ? req.user.id : null]));
}));

// Students can request another attempt; office grants by raising the limit for everyone via exam settings.

// ═════════════════════════ Certificates ═════════════════════════
router.get('/certificates', requirePerm('certificates.manage'), h(async (req, res) => {
  const certs = await db.many(
    `SELECT c.*, u.full_name, sp.student_code, co.name AS course_name, a.full_name AS approved_by_name, cb.full_name AS compiled_by_name
       FROM certificates c JOIN users u ON u.id=c.student_id JOIN student_profiles sp ON sp.user_id=c.student_id
       LEFT JOIN courses co ON co.id=sp.course_id LEFT JOIN users a ON a.id=c.approved_by LEFT JOIN users cb ON cb.id=c.compiled_by
      ORDER BY c.created_at DESC`);
  const candidates = (await studentSummaries(`sp.training_status <> 'withdrawn' AND NOT EXISTS (SELECT 1 FROM certificates x WHERE x.student_id=u.id)${require('../auth').seesTest(req.user) ? '' : ' AND NOT u.is_test'}`))
    .map((s) => ({ id: s.id, full_name: s.full_name, student_code: s.student_code, certificate_name: s.certificate_name,
      course_name: s.course_name, sessions_verified: s.sessions_verified, sessions_required: s.sessions_required,
      cbt_passed: !!s.cbt_passed, balance: s.balance, ...eligibility(s) }));
  res.json({ certificates: certs, candidates });
}));

router.post('/certificates/compile', requirePerm('certificates.manage'), h(async (req, res) => {
  const ids = (Array.isArray(req.body.student_ids) ? req.body.student_ids : []).map((x) => id(x));
  if (!ids.length) throw bad('Select at least one student');
  const made = await db.tx(async (c) => {
    const list = await studentSummaries('u.id = ANY($1)', [ids], c);
    const out = [];
    for (const s of list) {
      const el = eligibility(s);
      if (!el.eligible) throw bad(`${s.full_name} is not eligible: ${el.reasons.join(', ')}`);
      const n = (await c.one(`SELECT nextval('certificate_no_seq') AS n`)).n;
      const no = `MDS/CERT/${new Date().getFullYear()}/${String(n).padStart(4, '0')}`;
      const tpl = await certs.activeTemplate(c);
      const r = await c.one(`INSERT INTO certificates (student_id, certificate_no, name_on_certificate, compiled_by, template_id, course_name, completed_on, verify_code)
                             VALUES ($1,$2,$3,$4,$5,$6,(now() AT TIME ZONE $8)::date,$7)
                             ON CONFLICT (student_id) DO NOTHING RETURNING id`,
        [s.id, no, s.certificate_name || s.full_name, req.user.id, tpl?.id || null, s.course_name, certs.newVerifyCode(), db.TZ]);
      if (r) out.push(r.id);
    }
    await audit.log(req, 'certificate.compiled', 'certificate', null, { student_ids: ids, created: out.length }, c);
    if (out.length && req.user.role !== 'ceo') await notify({ role: 'ceo' }, { title: 'Certificates awaiting approval', body: `${out.length} certificate name(s) compiled by ${req.user.full_name}.`, kind: 'alert', link: '#/certificates', by: req.user.id }, c);
    return out.length;
  });
  res.json({ created: made });
}));

router.put('/certificates/:id', requirePerm('certificates.manage'), h(async (req, res) => {
  const cid = id(req.params.id);
  const name = str(req.body.name_on_certificate, 'Name on certificate', { required: true, min: 3, max: 120 });
  const before = await db.one(`SELECT * FROM certificates WHERE id=$1`, [cid]);
  if (!before) throw notFound('Certificate');
  if (before.status !== 'pending') throw bad('Approved certificates cannot be renamed');
  await db.tx(async (c) => {
    await c.query(`UPDATE certificates SET name_on_certificate=$2 WHERE id=$1`, [cid, name]);
    await c.query(`UPDATE student_profiles SET certificate_name=$2 WHERE user_id=$1`, [before.student_id, name]);
  });
  await audit.log(req, 'certificate.renamed', 'certificate', cid, { from: before.name_on_certificate, to: name });
  res.json({ ok: true });
}));

router.post('/certificates/:id/approve', requirePerm('certificates.approve'), h(async (req, res) => {
  const cid = id(req.params.id);
  await db.tx(async (c) => {
    const cur = await c.one(`SELECT status, compiled_by, student_id FROM certificates WHERE id=$1 FOR UPDATE`, [cid]);
    if (!cur) throw notFound('Certificate');
    if (cur.status !== 'pending') throw bad('This certificate has already been approved');
    if (cur.compiled_by === req.user.id && req.user.role !== 'ceo') throw forbidden('You compiled this certificate, so another staff member must approve it');
    // A payment may have been cancelled, or a lesson disputed, since the certificate was prepared. Only the CEO may approve it anyway.
    const [st] = await studentSummaries('u.id = $1', [cur.student_id], c);
    const el = st ? eligibility(st) : { eligible: false, reasons: ['Student account not found'] };
    if (!el.eligible && req.user.role !== 'ceo') throw bad(`This certificate can't be approved now: ${el.reasons.join(', ')}. Only the CEO can approve it anyway.`);
    const r = await c.one(`UPDATE certificates SET status='approved', approved_by=$2, approved_at=now() WHERE id=$1 RETURNING *`, [cid, req.user.id]);
    await c.query(`UPDATE student_profiles SET training_status='certified' WHERE user_id=$1`, [r.student_id]);
    await audit.log(req, 'certificate.approved', 'certificate', cid, { certificate_no: r.certificate_no, name: r.name_on_certificate }, c);
    await notify({ user: r.student_id }, { title: 'Your certificate is approved', body: `Certificate ${r.certificate_no} has been approved. You can now view and download it, and collect the original from the office.`, kind: 'certificate', link: '#/' }, c);
    if (req.user.role !== 'ceo') await notify({ role: 'ceo' }, { title: 'Certificate approved', body: `${req.user.full_name} approved certificate ${r.certificate_no} (${r.name_on_certificate}).`, kind: 'info', link: '#/certificates', by: req.user.id }, c);
  });
  res.json({ ok: true });
}));

router.post('/certificates/:id/status', requirePerm('certificates.manage'), h(async (req, res) => {
  const cid = id(req.params.id);
  const status = oneOf(req.body.status, 'Status', ['printed', 'collected'], { required: true });
  const r = await db.one(`UPDATE certificates SET status=$2, collected_at = CASE WHEN $2='collected' THEN now() ELSE collected_at END
                           WHERE id=$1 AND status IN ('approved','printed') RETURNING id`, [cid, status]);
  if (!r) throw bad('Certificate must be approved first');
  await audit.log(req, `certificate.${status}`, 'certificate', cid);
  res.json({ ok: true });
}));

router.get('/certificates/names.pdf', requirePerm('certificates.manage'), h(async (req, res) => {
  const status = req.query.status || null;
  const rows = await db.many(
    `SELECT c.certificate_no, c.name_on_certificate, c.status, sp.student_code, co.name AS course_name, c.approved_at
       FROM certificates c JOIN student_profiles sp ON sp.user_id=c.student_id LEFT JOIN courses co ON co.id=sp.course_id
      WHERE ($1::text IS NULL OR c.status=$1) ORDER BY c.certificate_no`, [status]);
  const s = await getSettings();
  pdf.report(res, {
    school: s.school, title: 'Certificate Name Compilation', subtitle: `${rows.length} name(s)${status ? ' · status: ' + status : ''}`,
    sections: [{ title: 'Names as they will appear on certificates', columns: [
      { label: '#', key: 'n', width: 25 }, { label: 'Certificate No.', key: 'certificate_no', width: 120 },
      { label: 'Name on certificate', key: 'name_on_certificate', width: 190 }, { label: 'Student ID', key: 'student_code', width: 80 },
      { label: 'Course', key: 'course_name', width: 110 }, { label: 'Status', key: 'status', width: 60 },
    ], rows: rows.map((r, i) => ({ ...r, n: i + 1 })) }],
  });
}));

router.get('/certificates/:id/pdf', h(async (req, res) => {
  const c = await db.one(
    `SELECT c.*, sp.student_code, COALESCE(c.course_name, co.name) AS course_name, a.full_name AS approved_by_name, ins.full_name AS instructor_name
       FROM certificates c JOIN student_profiles sp ON sp.user_id=c.student_id LEFT JOIN courses co ON co.id=sp.course_id
       LEFT JOIN users a ON a.id=c.approved_by LEFT JOIN users ins ON ins.id=sp.instructor_id WHERE c.id=$1`, [id(req.params.id)]);
  if (!c) throw notFound('Certificate');
  if (c.student_id !== req.user.id && !can(req.user, 'certificates.manage')) throw forbidden();
  if (c.status === 'pending' && c.student_id === req.user.id) throw bad('Certificate has not been approved yet');
  if (!c.verify_code) { // certificates made before verification existed get a code on first download
    c.verify_code = certs.newVerifyCode();
    await db.query('UPDATE certificates SET verify_code=$2 WHERE id=$1 AND verify_code IS NULL', [c.id, c.verify_code]);
  }
  const s = await getSettings();
  const tpl = c.template_id ? await db.one('SELECT * FROM certificate_templates WHERE id=$1', [c.template_id]) : await certs.activeTemplate();
  await certs.render(res, { template: tpl, school: s.school, data: certs.certData(c, req), filename: `certificate-${c.certificate_no}`,
    watermark: c.status === 'pending' ? 'DRAFT' : null });
}));

// ───── Certificate designs (CEO / developer only). Every save is a new version. ─────
router.get('/certificates/templates', requirePerm('certificates.design', 'certificates.manage'), h(async (_req, res) => {
  const list = await db.many(`SELECT t.id, t.name, t.background_upload_id, t.signature_upload_id, t.layout, t.active, t.created_at, u.full_name AS created_by_name,
                                     (SELECT count(*) FROM certificates c WHERE c.template_id = t.id) AS used
                                FROM certificate_templates t LEFT JOIN users u ON u.id = t.created_by ORDER BY t.id DESC LIMIT 50`);
  res.json({ templates: list, defaults: certs.DEFAULT_LAYOUT, fonts: Object.fromEntries(Object.entries(certs.FONTS).map(([k, f]) => [k, { label: f.label, file: f.file || null }])), placeholders: certs.PLACEHOLDERS });
}));

async function checkAsset(c, uploadId) {
  if (!uploadId) return null;
  const u = await c.one(`SELECT id, mime FROM uploads WHERE id=$1 AND purpose='certificate'`, [id(uploadId)]);
  if (!u) throw bad('Design image not found — upload it again');
  if (!['image/jpeg', 'image/png'].includes(u.mime)) throw bad('Design images must be JPG or PNG');
  return u.id;
}

router.post('/certificates/templates', requirePerm('certificates.design'), h(async (req, res) => {
  const name = str(req.body.name, 'Design name', { required: true, max: 80 });
  const layout = certs.cleanLayout(req.body.layout);
  const activate = req.body.activate !== false;
  const out = await db.tx(async (c) => {
    const bg = await checkAsset(c, req.body.background_upload_id);
    const sig = await checkAsset(c, req.body.signature_upload_id);
    if (activate) await c.query('UPDATE certificate_templates SET active=false WHERE active');
    const t = await c.one(`INSERT INTO certificate_templates (name, background_upload_id, signature_upload_id, layout, active, created_by)
                           VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [name, bg, sig, layout, activate, req.user.id]);
    await audit.log(req, 'certificate.design_saved', 'certificate_template', t.id, { name, activated: activate, background: bg, signature: sig }, c);
    if (req.user.role !== 'ceo') await notify({ role: 'ceo' }, { title: 'Certificate design changed', body: `${req.user.full_name} saved a new certificate design "${name}".`, kind: 'alert', link: '#/certificates?tab=design', by: req.user.id }, c);
    return t;
  });
  res.status(201).json(out);
}));

router.post('/certificates/templates/:id/activate', requirePerm('certificates.design'), h(async (req, res) => {
  const tid = id(req.params.id);
  await db.tx(async (c) => {
    if (!(await c.one('SELECT 1 FROM certificate_templates WHERE id=$1', [tid]))) throw notFound('Design');
    await c.query('UPDATE certificate_templates SET active=false WHERE active');
    await c.query('UPDATE certificate_templates SET active=true WHERE id=$1', [tid]);
    await audit.log(req, 'certificate.design_activated', 'certificate_template', tid, {}, c);
  });
  res.json({ ok: true });
}));

/** Preview a design with sample data (unsaved layouts are POSTed; saved ones by id). */
router.post('/certificates/templates/preview', requirePerm('certificates.design'), h(async (req, res) => {
  const s = await getSettings();
  const tpl = { layout: certs.cleanLayout(req.body.layout), background_upload_id: req.body.background_upload_id || null, signature_upload_id: req.body.signature_upload_id || null };
  for (const k of ['background_upload_id', 'signature_upload_id']) if (tpl[k]) tpl[k] = await checkAsset(db, tpl[k]);
  await certs.render(res, { template: tpl, school: s.school, filename: 'certificate-preview', watermark: 'SAMPLE',
    data: { name: 'Adaeze Chukwuemeka Okafor', course: 'Standard Driving Course', certificate_no: 'MDS/CERT/2026/0001', student_code: 'MDS26-0001',
      date: new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }), completed: '', signatory: req.user.full_name,
      verify_url: `${certs.publicBase(req)}/verify/SAMPLE`, ...certs.dateParts(new Date()), instructor: 'Emeka Obi' } });
}));

router.get('/certificates/mine', h(async (req, res) => {
  res.json(await db.one(`SELECT id, certificate_no, name_on_certificate, status, approved_at, verify_code FROM certificates WHERE student_id=$1`, [req.user.id]));
}));

// ═════════════════════════ Notifications ═════════════════════════
const INBOX = `
  FROM notifications n
  LEFT JOIN notification_reads r ON r.notification_id=n.id AND r.user_id=$1
  LEFT JOIN users cb ON cb.id = n.created_by
 WHERE (n.audience='all' OR (n.audience='role' AND n.target_role=$2) OR (n.audience='user' AND n.target_user_id=$1))
   AND n.created_at >= $3::timestamptz - interval '1 day'`;

router.get('/notifications', h(async (req, res) => {
  const u = req.user;
  res.json(await db.many(
    `SELECT n.id, n.title, n.body, n.kind, n.link, n.created_at, cb.full_name AS from_name, (r.read_at IS NOT NULL) AS read ${INBOX}
      ORDER BY n.created_at DESC LIMIT 100`, [req.user.id, req.user.role, u.created_at]));
}));
router.get('/notifications/unread-count', h(async (req, res) => {
  const u = req.user;
  res.json(await db.one(`SELECT count(*) AS n ${INBOX} AND r.read_at IS NULL`, [req.user.id, req.user.role, u.created_at]));
}));
/**
 * One cheap "anything new?" check that staff screens make every few seconds: unread count, newest notification,
 * and (for those who act on them) pending approvals and new applications. Any change makes the app refresh at once.
 */
router.get('/pulse', h(async (req, res) => {
  const u = req.user;
  res.json(await db.one(
    `SELECT (SELECT count(*) ${INBOX} AND r.read_at IS NULL)::int AS unread,
            (SELECT coalesce(max(n.id), 0) ${INBOX})::int AS latest,
            (SELECT n.title ${INBOX} AND r.read_at IS NULL ORDER BY n.id DESC LIMIT 1) AS latest_title,
            CASE WHEN $4 THEN (SELECT count(*) FROM approvals WHERE status = 'pending')::int END AS approvals,
            CASE WHEN $5 THEN (SELECT count(*) FROM enquiries WHERE status = 'new')::int END AS enquiries,
            CASE WHEN $6 THEN (SELECT id FROM presence_checks WHERE user_id=$1 AND result IS NULL AND due_at <= now()
                     AND ((pushed_at IS NULL AND due_at > now() - interval '2 hours') OR pushed_at > now() - make_interval(mins => $7::int)) ORDER BY due_at LIMIT 1) END AS presence`,
    [u.id, u.role, u.created_at, can(u, 'approvals.decide'), can(u, 'enquiries.manage'), can(u, 'attendance.clock'),
     Number((await getSettings()).attendance?.check_window_min) || 15]));
}));
router.post('/notifications/read', h(async (req, res) => {
  const ids = req.body.all ? null : (Array.isArray(req.body.ids) ? req.body.ids.map((x) => id(x)) : []);
  if (ids === null) {
    const u = req.user;
    await db.query(`INSERT INTO notification_reads (notification_id, user_id) SELECT n.id, $1 ${INBOX} AND r.read_at IS NULL ON CONFLICT DO NOTHING`,
      [req.user.id, req.user.role, u.created_at]);
  } else if (ids.length) {
    await db.query(`INSERT INTO notification_reads (notification_id, user_id) SELECT unnest($2::int[]), $1 ON CONFLICT DO NOTHING`, [req.user.id, ids]);
  }
  res.json({ ok: true });
}));
router.post('/notifications', requirePerm('notifications.send'), h(async (req, res) => {
  const title = str(req.body.title, 'Title', { required: true, max: 120 });
  const body = str(req.body.body, 'Message', { required: true, max: 1000 });
  const audience = oneOf(req.body.audience, 'Audience', ['all', 'role', 'user', 'my_students'], { required: true });
  const by = req.user.id;
  let count = 0;
  if (req.user.role === 'instructor' && !['user', 'my_students'].includes(audience)) throw forbidden('Instructors can message their own students only');
  if (audience === 'my_students') {
    const list = await db.many(`SELECT user_id FROM student_profiles WHERE instructor_id=$1 AND training_status IN ('enrolled','in_training','completed')`, [req.user.id]);
    for (const s of list) await notify({ user: s.user_id }, { title, body, kind: 'info', by });
    count = list.length;
  } else if (audience === 'user') {
    const uid = id(req.body.target_user_id, 'Recipient');
    if (req.user.role === 'instructor') {
      const ok = await db.one('SELECT 1 FROM student_profiles WHERE user_id=$1 AND instructor_id=$2', [uid, req.user.id]);
      if (!ok) throw forbidden('You can only message your own students');
    }
    await notify({ user: uid }, { title, body, kind: 'info', by });
    count = 1;
  } else if (audience === 'role') {
    const role = oneOf(req.body.target_role, 'Role', ROLES, { required: true });
    await notify({ role }, { title, body, kind: 'info', by });
  } else {
    await notify({ all: true }, { title, body, kind: 'info', by });
  }
  await audit.log(req, 'notification.sent', 'notification', null, { title, audience, target_role: req.body.target_role, target_user_id: req.body.target_user_id, count });
  res.json({ ok: true });
}));
router.get('/notifications/sent', requirePerm('notifications.send'), h(async (req, res) => {
  const all = req.user.role === 'ceo';
  res.json(await db.many(
    `SELECT n.*, u.full_name AS from_name, t.full_name AS target_name,
            (SELECT count(*) FROM notification_reads r WHERE r.notification_id=n.id) AS reads
       FROM notifications n LEFT JOIN users u ON u.id=n.created_by LEFT JOIN users t ON t.id=n.target_user_id
      WHERE n.created_by IS NOT NULL AND ($1 OR n.created_by=$2) ORDER BY n.created_at DESC LIMIT 100`, [all, req.user.id]));
}));

module.exports = { router };
