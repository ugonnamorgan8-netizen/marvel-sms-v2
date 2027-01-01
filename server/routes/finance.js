const router = require('express').Router();
const crypto = require('crypto');
const { rateLimit, store } = require('../ratelimit');
const db = require('../db');
const audit = require('../audit');
const pdf = require('../pdf');
const { requirePerm, can, CONFIRM_ROLES } = require('../auth');
const { getSettings, notify } = require('../services');
const { assertStudentAccess } = require('./people');
const { h, str, num, money, oneOf, date, id, bad, forbidden, notFound } = require('../util');

const ngn = (n) => '₦' + Number(n || 0).toLocaleString('en-NG');
const today = async (c) => (await c.one(`SELECT (now() AT TIME ZONE $1)::date AS d, to_char(now() AT TIME ZONE $1, 'HH24:MI') AS t`, [db.TZ]));

// ───────────────────────── Uploads (receipts / proofs) ─────────────────────────
const MIME = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
// Real file type from the first bytes — the declared MIME type is never trusted on its own.
function sniff(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length > 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (buf.length > 5 && buf.toString('latin1', 0, 5) === '%PDF-') return 'application/pdf';
  return null;
}
const PURPOSES = ['document', 'avatar', 'certificate'];
const uploadLimiter = rateLimit({ windowMs: 10 * 60_000, limit: 40, standardHeaders: true, legacyHeaders: false, store: store('upload'),
  keyGenerator: (req) => 'u' + req.user.id, message: { error: 'Too many uploads. Please wait a few minutes.' } });

router.post('/uploads', uploadLimiter, h(async (req, res) => {
  const m = /^data:([\w/+.-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(String(req.body.data || ''));
  if (!m) throw bad('Invalid file');
  if (!MIME.includes(m[1])) throw bad('Only JPG, PNG, WEBP images or PDF files are allowed');
  const purpose = req.body.purpose ? oneOf(req.body.purpose, 'Purpose', PURPOSES) : 'document';
  if (purpose === 'certificate' && !can(req.user, 'certificates.design')) throw forbidden();
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 3 * 1024 * 1024) throw bad('File is too large (max 3 MB)');
  const real = sniff(buf);
  if (!real || real !== m[1]) throw bad('The file content does not match its type');
  if (purpose === 'avatar' && !real.startsWith('image/')) throw bad('Profile photos must be images');
  // Per-user storage quota (keeps the free database tier healthy and stops abuse).
  const used = await db.one(`SELECT COALESCE(sum(size),0)::bigint AS n FROM uploads WHERE owner_id = $1 AND created_at > now() - interval '1 day'`, [req.user.id]);
  if (used.n + buf.length > 40 * 1024 * 1024) throw bad('Daily upload limit reached');
  const sha = crypto.createHash('sha256').update(buf).digest('hex');
  const r = await db.one('INSERT INTO uploads (owner_id, mime, size, sha256, data, purpose) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
    [req.user.id, real, buf.length, sha, buf, purpose]);
  res.status(201).json({ id: r.id });
}));

router.get('/uploads/:id', h(async (req, res) => {
  const u = await db.one('SELECT up.id, up.owner_id, up.mime, up.data, up.purpose, o.role AS owner_role FROM uploads up LEFT JOIN users o ON o.id = up.owner_id WHERE up.id = $1', [id(req.params.id)]);
  if (!u) throw notFound('File');
  // Profile photos: staff photos are for everyone signed in, student photos only for staff (and the student).
  // Certificate artwork includes the signature, so only people who handle certificates can open it.
  const shared = u.purpose === 'avatar' ? req.user.role !== 'student' || u.owner_role !== 'student'
    : u.purpose === 'certificate' && (can(req.user, 'certificates.design') || can(req.user, 'certificates.manage'));
  const staffOk = u.purpose === 'document' && (can(req.user, 'payments.view') || can(req.user, 'expenses.view'));
  if (!shared && u.owner_id !== req.user.id && !staffOk) {
    // a student may see proofs attached to their own payments (e.g. uploaded by the office)
    const mine = await db.one('SELECT 1 FROM payments WHERE proof_id = $1 AND student_id = $2', [u.id, req.user.id]);
    if (!mine) throw forbidden();
  }
  res.setHeader('Content-Type', u.mime);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // Even if a crafted file slipped through, it can't run scripts or reach anything when opened directly.
  res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
  res.setHeader('Content-Disposition', `inline; filename="file-${u.id}.${u.mime.split('/')[1]}"`);
  res.setHeader('Cache-Control', 'private, max-age=604800, immutable'); // ids are never reused
  res.send(u.data);
}));

// ───────────────────────── Charges (what a student owes) ─────────────────────────
const discounts = require('../discounts');

/** Who may give discounts: the CEO switches it on or off per admin / receptionist. */
router.get('/discount-access', h(async (req, res) => {
  if (req.user.role !== 'ceo') throw forbidden('Only the CEO can do that');
  res.json(await db.many(`SELECT id, full_name, username, role, can_give_discount FROM users WHERE role = ANY($1) AND status='active' AND NOT is_test ORDER BY array_position($1, role), full_name`, [discounts.GIVER_ROLES]));
}));
router.put('/discount-access/:id', h(async (req, res) => {
  if (req.user.role !== 'ceo') throw forbidden('Only the CEO can do that');
  const uid = id(req.params.id);
  const allowed = req.body.allowed === true;
  const u = await db.one(`UPDATE users SET can_give_discount=$2 WHERE id=$1 AND role = ANY($3) AND status='active' RETURNING id`, [uid, allowed, discounts.GIVER_ROLES]);
  if (!u) throw notFound('Staff member');
  await audit.log(req, allowed ? 'discount_access.granted' : 'discount_access.removed', 'user', uid, {});
  await notify({ user: uid }, allowed
    ? { title: 'You can now give discounts', body: 'The CEO has allowed you to give discounts, for example when approving a registration.', kind: 'info' }
    : { title: 'Discount permission removed', body: 'The CEO has removed your permission to give discounts.', kind: 'info' });
  res.json({ ok: true });
}));

/** Who may confirm payments: the CEO always; others only while the CEO has them switched on. */
router.get('/confirm-access', h(async (req, res) => {
  if (req.user.role !== 'ceo') throw forbidden('Only the CEO can do that');
  res.json(await db.many(`SELECT id, full_name, username, role, can_confirm_payments FROM users WHERE role = ANY($1) AND status='active' AND NOT is_test ORDER BY array_position($1, role), full_name`, [CONFIRM_ROLES]));
}));
router.put('/confirm-access/:id', h(async (req, res) => {
  if (req.user.role !== 'ceo') throw forbidden('Only the CEO can do that');
  const uid = id(req.params.id);
  const allowed = req.body.allowed === true;
  const u = await db.one(`UPDATE users SET can_confirm_payments=$2 WHERE id=$1 AND role = ANY($3) AND status='active' RETURNING id`, [uid, allowed, CONFIRM_ROLES]);
  if (!u) throw notFound('Staff member');
  await audit.log(req, allowed ? 'confirm_access.granted' : 'confirm_access.removed', 'user', uid, {});
  await notify({ user: uid }, allowed
    ? { title: 'You can now confirm payments', body: 'The CEO has chosen you to confirm payments. Always check that the money is in the school bank account first. You can\'t confirm payments you recorded yourself.', kind: 'info', link: '#/payments?status=pending' }
    : { title: 'Payment confirmation removed', body: 'The CEO has removed your permission to confirm payments. You can still record them.', kind: 'info' });
  res.json({ ok: true });
}));
/** Tells the people who can act on a waiting payment: the CEO and anyone the CEO has chosen. */
async function notifyConfirmers(msg, c) {
  await notify({ role: 'ceo' }, msg, c);
  const chosen = await c.many(`SELECT id FROM users WHERE can_confirm_payments AND role = ANY($1) AND status='active' AND NOT is_test AND id <> $2`, [CONFIRM_ROLES, msg.by || 0]);
  for (const u of chosen) await notify({ user: u.id }, msg, c);
}

router.post('/charges', requirePerm('charges.manage'), h(async (req, res) => {
  const student_id = id(req.body.student_id, 'Student');
  const kind = oneOf(req.body.kind, 'Type', ['license', 'permit', 'test', 'materials', 'other', 'discount'], { required: true });
  // Discounts: only the CEO or staff the CEO allows; recorded against training or licence services.
  if (kind === 'discount') {
    const ch = await db.tx((c) => discounts.addDiscount(c, req, { student_id, amount: req.body.amount, applies_to: req.body.applies_to || 'training', reason: req.body.description }));
    return res.status(201).json(ch);
  }
  const description = str(req.body.description, 'Description', { required: true, max: 200 });
  let amount = money(req.body.amount, 'Amount', { required: true });
  if (kind === 'discount') amount = -amount;
  const s = await getSettings();
  const needsApproval = kind === 'discount' && req.user.role !== 'ceo' && s.policy.discount_needs_approval;
  const out = await db.tx(async (c) => {
    const st = await c.one(`SELECT u.full_name FROM users u WHERE id=$1 AND role='student'`, [student_id]);
    if (!st) throw notFound('Student');
    const ch = await c.one(
      `INSERT INTO charges (student_id, kind, description, amount, status, created_by, approved_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [student_id, kind, description, amount, needsApproval ? 'pending_approval' : 'active', req.user.id, needsApproval ? null : req.user.id]);
    await audit.log(req, kind === 'discount' ? 'charge.discount' : 'charge.added', 'charge', ch.id, { student_id, kind, description, amount, needsApproval }, c);
    if (needsApproval) {
      await c.query(`INSERT INTO approvals (type, ref_id, summary, payload, reason, requested_by) VALUES ('charge_discount',$1,$2,$3,$4,$5)`,
        [ch.id, `Discount of ${ngn(-amount)} for ${st.full_name}`, { student_id, amount }, description, req.user.id]);
      await notify({ role: 'ceo' }, { title: 'Discount needs approval', body: `${req.user.full_name} requested a ${ngn(-amount)} discount for ${st.full_name}.`, kind: 'alert', link: '#/approvals', by: req.user.id }, c);
    } else if (kind !== 'discount') {
      await notify({ user: student_id }, { title: 'New charge on your account', body: `${description}: ${ngn(amount)}`, kind: 'payment', link: '#/pay' }, c);
    }
    return ch;
  });
  res.status(201).json(out);
}));

router.post('/charges/:id/void', requirePerm('charges.manage'), h(async (req, res) => {
  const cid = id(req.params.id);
  const reason = str(req.body.reason, 'Reason', { required: true, min: 5, max: 300 });
  const ch = await db.one(`SELECT c.*, u.full_name FROM charges c JOIN users u ON u.id = c.student_id WHERE c.id=$1`, [cid]);
  if (!ch || ch.status === 'void') throw notFound('Active charge');
  if (req.user.role === 'ceo') {
    await db.tx(async (c) => {
      await c.query(`UPDATE charges SET status='void', void_reason=$2 WHERE id=$1`, [cid, reason]);
      await audit.log(req, 'charge.voided', 'charge', cid, { reason, amount: ch.amount, student_id: ch.student_id }, c);
    });
    return res.json({ ok: true, done: true });
  }
  await requestApproval(req, 'charge_void', cid, `Remove charge "${ch.description}" (${ngn(ch.amount)}) from ${ch.full_name}`, { student_id: ch.student_id }, reason);
  res.json({ ok: true, pending: true });
}));

// ───────────────────────── Payments ─────────────────────────
async function computeFlags(c, { student_id, amount, method, paid_on, bank_reference, proof_id }, excludeId = 0) {
  const s = await getSettings(c);
  const flags = [];
  const t = await today(c);
  if (method === 'cash') flags.push('cash');
  if (method !== 'cash' && !proof_id) flags.push('no_proof');
  if (amount > (s.policy.large_payment_threshold || Infinity)) flags.push('large');
  const daysOld = Math.round((Date.parse(t.d) - Date.parse(paid_on)) / 864e5);
  if (daysOld > (s.policy.backdate_days_flag || 7)) flags.push('backdated');
  if (daysOld < 0) flags.push('future_date');
  if (bank_reference) {
    const dup = await c.one(`SELECT id FROM payments WHERE lower(bank_reference)=lower($1) AND status <> 'rejected' AND id <> $2 LIMIT 1`, [bank_reference, excludeId]);
    if (dup) flags.push('duplicate_reference');
  }
  if (proof_id) {
    const dup = await c.one(
      `SELECT p.id FROM payments p JOIN uploads up ON up.id = p.proof_id
        WHERE up.sha256 = (SELECT sha256 FROM uploads WHERE id=$1) AND p.status <> 'rejected' AND p.id <> $2 LIMIT 1`, [proof_id, excludeId]);
    if (dup) flags.push('duplicate_proof');
  }
  const bal = await c.one(
    `SELECT b.balance - COALESCE((SELECT sum(amount) FROM payments WHERE student_id=$1 AND status='pending' AND id <> $2),0) AS due
       FROM student_balances b WHERE b.student_id=$1`, [student_id, excludeId]);
  if (bal && amount > Math.max(0, bal.due)) flags.push('overpayment');
  return flags;
}

async function checkProof(c, proof_id, user) {
  if (!proof_id) return;
  const up = await c.one('SELECT owner_id FROM uploads WHERE id=$1', [proof_id]);
  if (!up) throw bad('Receipt upload not found');
  if (user.role === 'student' && up.owner_id !== user.id) throw forbidden();
}

/** If the bank already told us about this transfer, confirm it now (never fails the request). */
async function autoMatch(row) {
  if (row.method !== 'transfer') return row;
  try {
    const m = await require('../bankfeed').matchPayment(row.id);
    if (m?.payment) return { ...m.payment, auto_confirmed: true };
  } catch (e) { console.error('[bankfeed] matchPayment failed', e.message); }
  return row;
}

/** Keep serverless functions alive until background work finishes. */
function later(p) {
  if (process.env.VERCEL) { try { require('@vercel/functions').waitUntil(p); } catch { /* not on Vercel */ } }
  return p;
}

/** What the student still owes for a purpose, leaving out other pending payments (same rule as the Payments page). */
async function purposeDue(c, student_id, purpose_kind, excludeId = 0) {
  const r = await c.one(
    `SELECT b.balance - COALESCE((SELECT sum(amount) FROM payments WHERE student_id=$1 AND status='pending' AND id <> $2),0) AS owed,
            COALESCE((SELECT sum(amount) FROM charges WHERE student_id=$1 AND kind='license' AND status='active'),0) AS lic
       FROM student_balances b WHERE b.student_id=$1`, [student_id, excludeId]);
  const owed = Math.max(0, Number(r?.owed || 0)), lic = Number(r?.lic || 0);
  return purpose_kind === 'training' ? Math.max(0, owed - lic) : purpose_kind === 'license' ? Math.min(owed, lic) : owed;
}
const kindOf = (purpose) => (/^training \+/i.test(purpose || '') ? 'both' : /^licen[cs]e/i.test(purpose || '') ? 'license' : 'training');

/**
 * Reads the amount on the uploaded receipt (in the background, after the payment is saved).
 * If it differs from what was typed, the receipt amount is recorded, the student is told what is
 * still owed, and the payment is flagged so whoever confirms it sees both figures.
 */
async function checkReceipt(pid) {
  try {
    const p = await db.one(`SELECT p.*, up.data AS proof_data, up.mime AS proof_mime FROM payments p JOIN uploads up ON up.id = p.proof_id WHERE p.id=$1`, [pid]);
    if (!p || p.status !== 'pending') return null;
    if (!/^image\//.test(p.proof_mime || '')) {
      await db.query(`UPDATE payments SET receipt_read='not_image' WHERE id=$1 AND status='pending'`, [pid]);
      return null;
    }
    const r = await require('../receipt').readAmount(p.proof_data, p.proof_mime);
    if (!r) {
      await db.query(`UPDATE payments SET receipt_read='unreadable', flags = CASE WHEN 'receipt_unread' = ANY(flags) THEN flags ELSE array_append(flags, 'receipt_unread') END WHERE id=$1 AND status='pending'`, [pid]);
      return null;
    }
    if (Math.abs(r.amount - p.amount) < 1) {
      await db.query(`UPDATE payments SET receipt_amount=$2, receipt_read=$3 WHERE id=$1 AND status='pending'`, [pid, r.amount, r.how]);
      return r;
    }
    const out = await db.tx(async (c) => {
      const cur = await c.one(`SELECT * FROM payments WHERE id=$1 AND status='pending' FOR UPDATE`, [pid]);
      if (!cur) return null;
      const flags = [...new Set([...(await computeFlags(c, { ...cur, amount: r.amount }, pid)), ...cur.flags.filter((x) => ['after_hours'].includes(x)), 'amount_from_receipt'])];
      const due = await purposeDue(c, cur.student_id, kindOf(cur.purpose), pid);
      const type = r.amount < due ? 'part' : 'full';
      await c.query(`UPDATE payments SET claimed_amount = COALESCE(claimed_amount, amount), amount=$2, receipt_amount=$2, receipt_read=$3, flags=$4, payment_type=$5 WHERE id=$1`,
        [pid, r.amount, r.how, flags, type]);
      await audit.log(null, 'payment.amount_from_receipt', 'payment', pid, { typed: cur.amount, receipt: r.amount, how: r.how }, c);
      const left = Math.max(0, due - r.amount);
      await notify({ user: cur.student_id }, { title: 'We read your receipt',
        body: `Your receipt shows ${ngn(r.amount)} (you entered ${ngn(cur.amount)}), so ${ngn(r.amount)} has been recorded${type === 'part' ? ` as a part payment. After it's confirmed you'll still owe ${ngn(left)}` : ''}. If the receipt was read wrongly, tell the school office.`,
        kind: 'payment', link: '#/pay' }, c);
      return cur;
    });
    if (out && out.method === 'transfer') { try { await require('../bankfeed').matchPayment(pid); } catch (e) { console.error('[receipt] rematch failed', e.message); } }
    return r;
  } catch (e) {
    console.error('[receipt] check failed', e.message);
    return null;
  }
}

/** Student says "I have paid". Proof is required unless the bank feed confirms transfers automatically. */
router.post('/payments/submit', h(async (req, res) => {
  if (req.user.role !== 'student') throw forbidden();
  const feedOn = !!(await getSettings()).bank_feed?.enabled;
  const p = {
    student_id: req.user.id,
    amount: money(req.body.amount, 'Amount', { required: true }),
    method: oneOf(req.body.method || 'transfer', 'Method', ['transfer', 'pos'], { required: true }),
    paid_on: date(req.body.paid_on, 'Payment date', { required: true }),
    payer_name: str(req.body.payer_name, 'Name on the transfer', { required: true, max: 120 }),
    bank_reference: str(req.body.bank_reference, 'Transaction reference', { max: 80 }),
    purpose_kind: oneOf(req.body.purpose_kind || 'training', 'Purpose of payment', ['training', 'license', 'both']), // older app versions sent no purpose
    purpose: str(req.body.purpose, 'Purpose', { max: 120 }),
    proof_id: num(req.body.proof_id, 'Receipt', { required: !feedOn, int: true, min: 1 }),
    payment_type: oneOf(req.body.payment_type || 'full', 'Payment type', ['full', 'part']),
  };
  p.purpose = { training: 'Training', license: 'License services', both: 'Training + license services' }[p.purpose_kind] + (p.purpose ? ` — ${p.purpose}` : '');
  const licenseItem = ((await getSettings()).price_list || []).find((x) => x.kind === 'license');
  if (!p.proof_id && p.method !== 'transfer') throw bad('Attach the POS receipt');
  const row = await db.tx(async (c) => {
    await checkProof(c, p.proof_id, req.user);
    // Paying for licence services adds the licence fee (from the CEO's price list) to the student's bill once.
    if (p.purpose_kind !== 'training' && Number(licenseItem?.amount) > 0
        && !(await c.one(`SELECT 1 FROM charges WHERE student_id=$1 AND kind='license' AND status <> 'void'`, [p.student_id]))) {
      await c.query(`INSERT INTO charges (student_id, kind, description, amount, created_by, approved_by) VALUES ($1,'license',$2,$3,$1,NULL)`,
        [p.student_id, licenseItem.description || 'License services', licenseItem.amount]);
    }
    const flags = await computeFlags(c, p);
    const due = await purposeDue(c, p.student_id, p.purpose_kind);
    if (p.payment_type === 'part' && due > 0 && p.amount >= due) throw bad(`A part payment must be less than the ${ngn(due)} you owe. Choose "Full payment" instead.`);
    // Paying less than what's owed is a part payment, whatever was ticked.
    const type = due > 0 && p.amount < due ? 'part' : p.payment_type;
    const r = await c.one(
      `INSERT INTO payments (student_id, amount, method, paid_on, payer_name, bank_reference, purpose, proof_id, flags, submitted_by, submitted_via, payment_type)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$1,'student',$10) RETURNING *`,
      [p.student_id, p.amount, p.method, p.paid_on, p.payer_name, p.bank_reference, p.purpose, p.proof_id, flags, type]);
    await audit.log(req, 'payment.submitted', 'payment', r.id, { amount: p.amount, flags }, c);
    if (!(feedOn && p.method === 'transfer')) {
      await notifyConfirmers({ title: 'Payment to verify', body: `${req.user.full_name} reported a ${ngn(p.amount)} payment. Check the bank account and confirm.`, kind: 'payment', link: `#/payments?open=${r.id}`, by: req.user.id }, c);
    }
    return r;
  });
  const out = await autoMatch(row);
  if (out.proof_id && out.status === 'pending') later(checkReceipt(out.id));
  res.status(201).json(req.user.role === 'student' ? forStudent(out) : out);
}));

/** Office records a payment made at the desk (POS/cash/transfer). */
router.post('/payments', requirePerm('payments.record'), h(async (req, res) => {
  const s = await getSettings();
  const p = {
    student_id: id(req.body.student_id, 'Student'),
    amount: money(req.body.amount, 'Amount', { required: true }),
    method: oneOf(req.body.method, 'Method', ['transfer', 'pos', 'cash'], { required: true }),
    paid_on: date(req.body.paid_on, 'Payment date', { required: true }),
    payer_name: str(req.body.payer_name, 'Payer name', { max: 120 }),
    bank_reference: str(req.body.bank_reference, 'Reference', { max: 80 }),
    purpose: str(req.body.purpose, 'Purpose', { max: 120 }),
    proof_id: num(req.body.proof_id, 'Receipt', { int: true, min: 1 }),
    note: str(req.body.note, 'Note', { max: 300 }),
  };
  if (p.method === 'cash' && !s.policy.allow_cash) throw bad('Cash payments are disabled. Ask the student to pay into the school account.');
  const row = await db.tx(async (c) => {
    const st = await c.one(`SELECT full_name FROM users WHERE id=$1 AND role='student'`, [p.student_id]);
    if (!st) throw notFound('Student');
    await checkProof(c, p.proof_id, req.user);
    const flags = await computeFlags(c, p);
    const r = await c.one(
      `INSERT INTO payments (student_id, amount, method, paid_on, payer_name, bank_reference, purpose, proof_id, flags, note, submitted_by, submitted_via)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'staff') RETURNING *`,
      [p.student_id, p.amount, p.method, p.paid_on, p.payer_name, p.bank_reference, p.purpose, p.proof_id, flags, p.note, req.user.id]);
    await audit.log(req, 'payment.recorded', 'payment', r.id, { student_id: p.student_id, amount: p.amount, method: p.method, flags }, c);
    await notify({ user: p.student_id }, { title: 'Payment recorded', body: `The office recorded a ${ngn(p.amount)} ${p.method} payment for you. You'll get a receipt once it is confirmed. If this is wrong, tell the CEO immediately.`, kind: 'payment', link: '#/pay' }, c);
    if (req.user.role !== 'ceo') {
      await notifyConfirmers({ title: 'Payment awaiting confirmation', body: `${req.user.full_name} recorded ${ngn(p.amount)} (${p.method}) for ${st.full_name}.`, kind: 'payment', link: `#/payments?open=${r.id}`, by: req.user.id }, c);
    }
    return r;
  });
  const out = await autoMatch(row);
  if (out.proof_id && out.status === 'pending') later(checkReceipt(out.id));
  res.status(201).json(out);
}));

const PAY_SELECT = `
  SELECT p.*, u.full_name AS student_name, sp.student_code,
         sb.full_name AS submitted_by_name, cb.full_name AS confirmed_by_name, rb.full_name AS reconciled_by_name,
         (SELECT mime FROM uploads WHERE id = p.proof_id) AS proof_mime
    FROM payments p
    JOIN users u ON u.id = p.student_id
    JOIN student_profiles sp ON sp.user_id = p.student_id
    LEFT JOIN users sb ON sb.id = p.submitted_by
    LEFT JOIN users cb ON cb.id = p.confirmed_by
    LEFT JOIN users rb ON rb.id = p.reconciled_by`;

router.get('/payments', requirePerm('payments.view'), h(async (req, res) => {
  const w = [];
  const prm = [];
  const add = (sql, v) => { prm.push(v); w.push(sql.replace('?', `$${prm.length}`)); };
  if (!require('../auth').seesTest(req.user)) w.push('NOT u.is_test');
  if (req.query.status) add('p.status = ?', req.query.status);
  if (req.query.student_id) add('p.student_id = ?', id(req.query.student_id, 'Student'));
  if (req.query.flagged === '1') w.push(`cardinality(p.flags) > 0 AND p.status <> 'rejected'`);
  if (req.query.unreconciled === '1') w.push(`p.status = 'confirmed' AND p.reconciled_at IS NULL`);
  if (req.query.from) add('p.paid_on >= ?', date(req.query.from, 'From'));
  if (req.query.to) add('p.paid_on <= ?', date(req.query.to, 'To'));
  if (req.query.q) {
    prm.push(`%${String(req.query.q).toLowerCase()}%`);
    const n = `$${prm.length}`;
    w.push(`(lower(u.full_name) LIKE ${n} OR lower(sp.student_code) LIKE ${n} OR lower(p.receipt_no) LIKE ${n} OR lower(p.bank_reference) LIKE ${n})`);
  }
  const rows = await db.many(`${PAY_SELECT} ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY p.created_at DESC LIMIT 500`, prm);
  res.json(rows);
}));

/** What a student may see of their own payment: not the office's fraud warnings or notes. */
const forStudent = (p) => ({ ...p, flags: [], note: null });
router.get('/payments/mine', h(async (req, res) => {
  res.json((await db.many(`${PAY_SELECT} WHERE p.student_id = $1 ORDER BY p.created_at DESC`, [req.user.id])).map(forStudent));
}));

router.get('/payments/:id', h(async (req, res) => {
  const p = await db.one(`${PAY_SELECT} WHERE p.id = $1`, [id(req.params.id)]);
  if (!p) throw notFound('Payment');
  if (!can(req.user, 'payments.view') && p.student_id !== req.user.id) throw forbidden();
  const history = can(req.user, 'payments.view')
    ? await db.many(`SELECT at, actor_name, actor_role, action, details FROM audit_log WHERE entity='payment' AND entity_id=$1 ORDER BY id`, [String(p.id)])
    : [];
  res.json({ ...(can(req.user, 'payments.view') ? p : forStudent(p)), history });
}));

router.post('/payments/:id/confirm', requirePerm('payments.confirm'), h(async (req, res) => {
  const pid = id(req.params.id);
  const s = await getSettings();
  const out = await db.tx(async (c) => {
    const p = await c.one('SELECT * FROM payments WHERE id=$1 FOR UPDATE', [pid]);
    if (!p) throw notFound('Payment');
    if (p.status !== 'pending') throw bad(`This payment is already ${p.status}`);
    // Whoever confirms can set the amount to what the receipt/bank actually shows.
    const fixed = req.body.amount == null || req.body.amount === '' ? null : money(req.body.amount, 'Amount received', { required: true });
    if (fixed != null && Math.abs(fixed - p.amount) >= 0.01) {
      const due = await purposeDue(c, p.student_id, kindOf(p.purpose), pid);
      await c.query(`UPDATE payments SET claimed_amount = COALESCE(claimed_amount, amount), amount=$2, payment_type=$3 WHERE id=$1`, [pid, fixed, fixed < due ? 'part' : 'full']);
      await audit.log(req, 'payment.amount_corrected', 'payment', pid, { from: p.amount, to: fixed }, c);
      p.amount = fixed;
    }
    if (p.submitted_by === req.user.id && req.user.role !== 'ceo') {
      throw forbidden('Segregation of duties: someone else must confirm a payment you recorded.');
    }
    if (p.amount > (s.policy.large_payment_threshold || Infinity) && req.user.role !== 'ceo') {
      throw forbidden(`Payments above ${ngn(s.policy.large_payment_threshold)} must be confirmed by the CEO.`);
    }
    const t = await today(c);
    const flags = [...p.flags];
    if ((t.t < s.policy.work_start || t.t > s.policy.work_end) && !flags.includes('after_hours')) flags.push('after_hours');
    const seq = (await c.one(`SELECT nextval('receipt_no_seq') AS n`)).n;
    const receipt_no = `MR-${String(seq).padStart(6, '0')}`;
    const r = await c.one(
      `UPDATE payments SET status='confirmed', receipt_no=$2, confirmed_by=$3::int, confirmed_at=now(), flags=$4,
              reconciled_by = CASE WHEN $5::boolean THEN $3::int END, reconciled_at = CASE WHEN $5::boolean THEN now() END
        WHERE id=$1 RETURNING *`,
      [pid, receipt_no, req.user.id, flags, req.user.role === 'ceo' && req.body.reconciled === true]);
    await audit.log(req, 'payment.confirmed', 'payment', pid, { receipt_no, amount: p.amount, student_id: p.student_id, flags }, c);
    const left = Math.max(0, Number((await c.one('SELECT balance FROM student_balances WHERE student_id=$1', [p.student_id]))?.balance || 0));
    await notify({ user: p.student_id }, { title: 'Payment confirmed', body: `We received ${ngn(p.amount)}. Receipt ${receipt_no} is ready to download.${left > 0 ? ` Remaining balance: ${ngn(left)}.` : ' You have paid in full.'}`, kind: 'payment', link: '#/pay' }, c);
    // first payment moves the student into training
    await c.query(`UPDATE student_profiles SET training_status='in_training' WHERE user_id=$1 AND training_status='enrolled'`, [p.student_id]);
    return r;
  });
  await require('../certs').autoIssue(out.student_id); // a cleared balance may complete the requirements
  res.json(out);
}));

router.post('/payments/:id/reject', requirePerm('payments.confirm'), h(async (req, res) => {
  const pid = id(req.params.id);
  const reason = str(req.body.reason, 'Reason', { required: true, min: 5, max: 300 });
  await db.tx(async (c) => {
    const p = await c.one('SELECT * FROM payments WHERE id=$1 FOR UPDATE', [pid]);
    if (!p) throw notFound('Payment');
    if (p.status !== 'pending') throw bad(`This payment is already ${p.status}`);
    await c.query(`UPDATE payments SET status='rejected', reject_reason=$2, confirmed_by=$3, confirmed_at=now() WHERE id=$1`, [pid, reason, req.user.id]);
    await audit.log(req, 'payment.rejected', 'payment', pid, { reason, amount: p.amount }, c);
    await notify({ user: p.student_id }, { title: 'Payment not confirmed', body: `Your ${ngn(p.amount)} payment could not be confirmed: ${reason}`, kind: 'alert', link: '#/pay' }, c);
    if (req.user.role !== 'ceo') await notify({ role: 'ceo' }, { title: 'Payment rejected', body: `${req.user.full_name} rejected a ${ngn(p.amount)} payment: ${reason}`, kind: 'alert', link: `#/payments?open=${pid}`, by: req.user.id }, c);
  });
  res.json({ ok: true });
}));

/** CEO ticks confirmed payments off against the real bank statement. */
router.post('/payments/reconcile', requirePerm('payments.reconcile'), h(async (req, res) => {
  const ids = (Array.isArray(req.body.ids) ? req.body.ids : []).map((x) => id(x));
  if (!ids.length) throw bad('Select at least one payment');
  const r = await db.tx(async (c) => {
    const rows = await c.many(
      `UPDATE payments SET reconciled_by=$2, reconciled_at=now() WHERE id = ANY($1) AND status='confirmed' AND reconciled_at IS NULL RETURNING id, amount`,
      [ids, req.user.id]);
    await audit.log(req, 'payment.reconciled', 'payment', null, { ids: rows.map((x) => x.id), total: rows.reduce((a, x) => a + x.amount, 0) }, c);
    return rows.length;
  });
  res.json({ reconciled: r });
}));

// The office may still ask for a receipt to be cancelled; only the CEO can actually do it.
router.post('/payments/:id/void', requirePerm('payments.record'), h(async (req, res) => {
  const pid = id(req.params.id);
  const reason = str(req.body.reason, 'Reason', { required: true, min: 5, max: 300 });
  const p = await db.one(`SELECT p.*, u.full_name FROM payments p JOIN users u ON u.id=p.student_id WHERE p.id=$1`, [pid]);
  if (!p || p.status !== 'confirmed') throw bad('Only confirmed payments can be voided');
  if (req.user.role === 'ceo') {
    await voidPayment(req, pid, reason);
    return res.json({ ok: true, done: true });
  }
  await requestApproval(req, 'payment_void', pid, `Void receipt ${p.receipt_no} (${ngn(p.amount)}) for ${p.full_name}`, { student_id: p.student_id }, reason);
  res.json({ ok: true, pending: true });
}));

/**
 * CEO only: a confirmed payment was recorded with the wrong amount. Confirmed receipts can't be edited,
 * so the old receipt is voided and a new one is issued for the right amount, pointing back to it.
 */
router.post('/payments/:id/correct', h(async (req, res) => {
  if (req.user.role !== 'ceo') throw forbidden('Only the CEO can correct a confirmed payment');
  const pid = id(req.params.id);
  const amount = money(req.body.amount, 'Correct amount', { required: true });
  const reason = str(req.body.reason, 'Reason', { required: true, min: 5, max: 300 });
  const out = await db.tx(async (c) => {
    const p = await c.one(`SELECT * FROM payments WHERE id=$1 FOR UPDATE`, [pid]);
    if (!p || p.status !== 'confirmed') throw bad('Only confirmed payments can be corrected');
    if (Math.abs(amount - p.amount) < 0.01) throw bad('That is already the amount on this receipt');
    await voidPayment(req, pid, `Amount corrected from ${ngn(p.amount)} to ${ngn(amount)}: ${reason}`, c);
    const due = await purposeDue(c, p.student_id, kindOf(p.purpose));
    const seq = (await c.one(`SELECT nextval('receipt_no_seq') AS n`)).n;
    const receipt_no = `MR-${String(seq).padStart(6, '0')}`;
    const flags = [...new Set([...p.flags.filter((x) => !['duplicate_proof', 'duplicate_reference', 'overpayment'].includes(x)), 'corrected'])];
    const r = await c.one(
      `INSERT INTO payments (student_id, amount, method, paid_on, payer_name, bank_reference, purpose, proof_id, flags, note, submitted_by, submitted_via,
                             status, receipt_no, confirmed_by, confirmed_at, claimed_amount, receipt_amount, receipt_read, payment_type, corrects_payment_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'confirmed',$13,$14,now(),$15,$16,$17,$18,$19) RETURNING *`,
      [p.student_id, amount, p.method, p.paid_on, p.payer_name, p.bank_reference, p.purpose, p.proof_id, flags,
       `Corrects receipt ${p.receipt_no}: ${reason}`, p.submitted_by, p.submitted_via, receipt_no, req.user.id,
       p.claimed_amount ?? p.amount, p.receipt_amount, p.receipt_read, amount < due ? 'part' : 'full', pid]);
    await audit.log(req, 'payment.corrected', 'payment', r.id, { replaces: p.receipt_no, from: p.amount, to: amount, reason, receipt_no }, c);
    const left = Math.max(0, Number((await c.one('SELECT balance FROM student_balances WHERE student_id=$1', [p.student_id]))?.balance || 0));
    await notify({ user: p.student_id }, { title: 'Payment corrected', body: `Your payment has been corrected to ${ngn(amount)}. New receipt ${receipt_no} replaces ${p.receipt_no}.${left > 0 ? ` Remaining balance: ${ngn(left)}.` : ''}`, kind: 'payment', link: '#/pay' }, c);
    return r;
  });
  res.json(out);
}));

async function voidPayment(req, pid, reason, c = null) {
  const run = async (c) => {
    const p = await c.one(`UPDATE payments SET status='voided', void_reason=$2 WHERE id=$1 AND status='confirmed' RETURNING *`, [pid, reason]);
    if (!p) throw bad('Payment is not confirmed');
    await audit.log(req, 'payment.voided', 'payment', pid, { reason, amount: p.amount, receipt_no: p.receipt_no }, c);
    await notify({ user: p.student_id }, { title: 'Receipt voided', body: `Receipt ${p.receipt_no} (${ngn(p.amount)}) was voided: ${reason}`, kind: 'alert', link: '#/pay' }, c);
  };
  return c ? run(c) : db.tx(run);
}

router.get('/payments/:id/receipt', h(async (req, res) => {
  const p = await db.one(`${PAY_SELECT} WHERE p.id=$1`, [id(req.params.id)]);
  if (!p) throw notFound('Payment');
  if (!can(req.user, 'payments.view') && p.student_id !== req.user.id) throw forbidden();
  if (p.status !== 'confirmed') throw bad('A receipt is only available for confirmed payments');
  const bal = await db.one(
    `SELECT (SELECT COALESCE(sum(amount),0) FROM charges WHERE student_id=$1 AND status='active')
          - (SELECT COALESCE(sum(amount),0) FROM payments WHERE student_id=$1 AND status='confirmed' AND confirmed_at <= $2) AS balance`,
    [p.student_id, p.confirmed_at]);
  const s = await getSettings();
  pdf.receipt(res, { school: s.school, bank: s.bank, p: { ...p, balance: bal.balance } });
}));

// ───────────────────────── Expenses ─────────────────────────
router.get('/expenses', requirePerm('expenses.record', 'expenses.view'), h(async (req, res) => {
  const mineOnly = !can(req.user, 'expenses.view');
  const rows = await db.many(
    `SELECT e.*, r.full_name AS recorded_by_name, d.full_name AS decided_by_name, v.name AS vehicle_name
       FROM expenses e LEFT JOIN users r ON r.id=e.recorded_by LEFT JOIN users d ON d.id=e.decided_by LEFT JOIN vehicles v ON v.id=e.vehicle_id
      ${mineOnly ? 'WHERE e.recorded_by = $1' : 'WHERE $1::int IS NOT NULL'}
      ORDER BY e.created_at DESC LIMIT 500`, [req.user.id]);
  res.json(rows);
}));

router.post('/expenses', requirePerm('expenses.record'), h(async (req, res) => {
  const e = {
    category: str(req.body.category, 'Category', { required: true, max: 60 }),
    description: str(req.body.description, 'Description', { required: true, max: 300 }),
    amount: money(req.body.amount, 'Amount', { required: true }),
    spent_on: date(req.body.spent_on, 'Date', { required: true }),
    vehicle_id: num(req.body.vehicle_id, 'Vehicle', { int: true, min: 1 }),
    proof_id: num(req.body.proof_id, 'Receipt', { int: true, min: 1 }),
  };
  const isCeo = req.user.role === 'ceo';
  const r = await db.tx(async (c) => {
    const r = await c.one(
      `INSERT INTO expenses (category, description, amount, spent_on, vehicle_id, proof_id, recorded_by, status, decided_by, decided_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [e.category, e.description, e.amount, e.spent_on, e.vehicle_id, e.proof_id, req.user.id,
       isCeo ? 'approved' : 'pending', isCeo ? req.user.id : null, isCeo ? new Date() : null]);
    await audit.log(req, 'expense.recorded', 'expense', r.id, e, c);
    if (!isCeo) await notify({ role: 'ceo' }, { title: 'Expense needs approval', body: `${req.user.full_name}: ${e.category} — ${ngn(e.amount)}${e.proof_id ? '' : ' (no receipt attached)'}`, kind: 'alert', link: '#/expenses', by: req.user.id }, c);
    return r;
  });
  res.status(201).json(r);
}));

router.post('/expenses/:id/decide', requirePerm('approvals.decide'), h(async (req, res) => {
  const eid = id(req.params.id);
  const decision = oneOf(req.body.decision, 'Decision', ['approved', 'rejected'], { required: true });
  const note = str(req.body.note, 'Note', { max: 300 });
  await db.tx(async (c) => {
    const e = await c.one(`UPDATE expenses SET status=$2, decided_by=$3, decided_at=now(), decision_note=$4 WHERE id=$1 AND status='pending' RETURNING *`,
      [eid, decision, req.user.id, note]);
    if (!e) throw bad('Expense is not pending');
    await audit.log(req, `expense.${decision}`, 'expense', eid, { amount: e.amount, note }, c);
    await notify({ user: e.recorded_by }, { title: `Expense ${decision}`, body: `${e.category} — ${ngn(e.amount)}${note ? ': ' + note : ''}`, kind: 'info', link: '#/expenses' }, c);
  });
  res.json({ ok: true });
}));

// ───────────────────────── Approvals (maker–checker) ─────────────────────────
async function requestApproval(req, type, ref_id, summary, payload, reason) {
  await db.tx(async (c) => {
    const dup = await c.one(`SELECT 1 FROM approvals WHERE type=$1 AND ref_id=$2 AND status='pending'`, [type, ref_id]);
    if (dup) throw bad('A request for this is already waiting for the CEO');
    const a = await c.one(`INSERT INTO approvals (type, ref_id, summary, payload, reason, requested_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [type, ref_id, summary, payload, reason, req.user.id]);
    await audit.log(req, 'approval.requested', 'approval', a.id, { type, ref_id, summary, reason }, c);
    await notify({ role: 'ceo' }, { title: 'Approval needed', body: `${req.user.full_name}: ${summary}. Reason: ${reason}`, kind: 'alert', link: '#/approvals', by: req.user.id }, c);
  });
}

router.get('/approvals', h(async (req, res) => {
  const all = can(req.user, 'approvals.decide');
  const rows = await db.many(
    `SELECT a.*, r.full_name AS requested_by_name, r.role AS requested_by_role, d.full_name AS decided_by_name
       FROM approvals a LEFT JOIN users r ON r.id=a.requested_by LEFT JOIN users d ON d.id=a.decided_by
      WHERE ($1 OR a.requested_by = $2) ${req.query.status ? 'AND a.status = $3' : ''}
      ORDER BY (a.status='pending') DESC, a.created_at DESC LIMIT 300`,
    req.query.status ? [all, req.user.id, req.query.status] : [all, req.user.id]);
  res.json(rows);
}));

router.post('/approvals/:id/decide', requirePerm('approvals.decide'), h(async (req, res) => {
  const aid = id(req.params.id);
  const decision = oneOf(req.body.decision, 'Decision', ['approved', 'rejected'], { required: true });
  const note = str(req.body.note, 'Note', { max: 300 });
  await db.tx(async (c) => {
    const a = await c.one(`SELECT * FROM approvals WHERE id=$1 FOR UPDATE`, [aid]);
    if (!a || a.status !== 'pending') throw bad('This request has already been decided');
    if (decision === 'approved') {
      if (a.type === 'charge_discount') await c.query(`UPDATE charges SET status='active', approved_by=$2 WHERE id=$1 AND status='pending_approval'`, [a.ref_id, req.user.id]);
      if (a.type === 'charge_void') await c.query(`UPDATE charges SET status='void', void_reason=$2, approved_by=$3 WHERE id=$1`, [a.ref_id, a.reason, req.user.id]);
      if (a.type === 'payment_void') await voidPayment(req, a.ref_id, a.reason, c);
    } else if (a.type === 'charge_discount') {
      await c.query(`UPDATE charges SET status='void', void_reason='Discount rejected by CEO' WHERE id=$1`, [a.ref_id]);
    }
    await c.query(`UPDATE approvals SET status=$2, decided_by=$3, decided_at=now(), decision_note=$4 WHERE id=$1`, [aid, decision, req.user.id, note]);
    await audit.log(req, `approval.${decision}`, 'approval', aid, { type: a.type, ref_id: a.ref_id, summary: a.summary, note }, c);
    await notify({ user: a.requested_by }, { title: `Request ${decision}`, body: `${a.summary}${note ? ' — ' + note : ''}`, kind: 'info', link: '#/approvals' }, c);
    if (a.type === 'charge_discount' && decision === 'approved' && a.payload?.student_id) {
      await notify({ user: a.payload.student_id }, { title: 'Discount applied', body: `A discount of ${ngn(Math.abs(a.payload.amount))} was applied to your account.`, kind: 'payment', link: '#/pay' }, c);
    }
    return a;
  }).then((a) => (a.type === 'charge_discount' && decision === 'approved' && a.payload?.student_id ? require('../certs').autoIssue(a.payload.student_id) : null));
  res.json({ ok: true });
}));

module.exports = { router, checkReceipt };
