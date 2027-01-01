// Automatic payment confirmation — no payment gateway, no manual bank checking.
//
// The school's own bank already sends a credit alert (SMS and/or email) for every transfer into its account.
// Those alerts are forwarded to the app (an SMS-forwarder on the office phone, or a free Google Apps Script on
// the school Gmail), parsed here, matched to the student by the Student ID in the narration, and the payment is
// confirmed instantly with a receipt. Bank statements (CSV) can be imported too: they reconcile automatically.
const crypto = require('crypto');
const db = require('./db');
const audit = require('./audit');
const { getSettings, notify } = require('./services');
const { forbidden } = require('./util');

const ngn = (n) => '₦' + Number(n || 0).toLocaleString('en-NG');

// ───────────────────────── Parsing ─────────────────────────
function normalize(t) {
  return String(t || '')
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, '\n')
    .replace(/<\/t[dh]>/gi, ' : ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ').replace(/&amp;/gi, '&').replace(/&#8358;|&#x20a6;|₦/gi, 'NGN ')
    .replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/(?:\s*:\s*){2,}/g, ': ')
    .trim();
}
const KEYS = ['Acct', 'Acc', 'Ac', 'A/C', 'Account Number', 'Account No', 'Account', 'Amt', 'Amount', 'CR', 'DR', 'Credit', 'Debit',
  'Desc', 'Des', 'Description', 'Narration', 'Narr', 'Remarks', 'Remark', 'Details', 'Purpose', 'Ref', 'Reference', 'Trans Ref', 'Transaction Ref',
  'Transaction Reference', 'Session ID', 'SessionID', 'DT', 'Date', 'Time', 'Value Date', 'Bal', 'Avail Bal', 'Available Balance', 'Avail Balance',
  'Balance', 'Txn', 'Type', 'Transaction Type', 'Sender', 'Sender Name', 'From', 'Originator', 'Beneficiary', 'Location', 'Branch'];
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const KEY_ALT = KEYS.slice().sort((a, b) => b.length - a.length).map(esc).join('|');
function field(t, names) {
  const re = new RegExp(`(?:^|\\n|[\\s;,|])(?:${names.map(esc).join('|')})\\s*[:=\\-]\\s*(.+?)(?=(?:\\s|;|,|\\|)(?:${KEY_ALT})\\s*[:=\\-]|\\n|$)`, 'i');
  const m = re.exec(t);
  return m ? (m[1].replace(/[\s:|;,]+$/, '').trim() || null) : null;
}
const AMT_RE = /(?:NGN|N|NG)\s?:?\s?([\d,]+(?:\.\d{1,2})?)\b|\b([\d]{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+\.\d{2})\b/i;
const money = (s) => { if (!s) return null; const m = AMT_RE.exec(s); if (!m) return null; const v = parseFloat((m[1] || m[2]).replace(/,/g, '')); return Number.isFinite(v) && v > 0 ? v : null; };
const STUDENT_RE = /\bMDS\s?(\d{2})\s?[-\/ ]?\s?(\d{4})\b/i;
const studentCode = (s) => { const m = STUDENT_RE.exec(s || ''); return m ? `MDS${m[1]}-${m[2]}` : null; };

function parseDate(s) {
  if (!s) return null;
  const M = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
  let m = /(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})(?:\D+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?/i.exec(s);
  let d, mo, y, hh = 12, mi = 0;
  if (m) { d = +m[1]; mo = +m[2] - 1; y = +m[3]; if (m[4]) { hh = +m[4]; mi = +m[5]; if (m[7]) hh = (hh % 12) + (/pm/i.test(m[7]) ? 12 : 0); } }
  else if ((m = /(\d{1,2})[\s\-]([A-Za-z]{3})[A-Za-z]*[\s\-,]+(\d{2,4})(?:\D+(\d{1,2}):(\d{2}))?/.exec(s))) { d = +m[1]; mo = M[m[2].toLowerCase()]; y = +m[3]; if (m[4]) { hh = +m[4]; mi = +m[5]; } }
  else if ((m = /(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(s))) { y = +m[1]; mo = +m[2] - 1; d = +m[3]; if (m[4]) { hh = +m[4]; mi = +m[5]; } }
  else return null;
  if (y < 100) y += 2000;
  if (mo === undefined || mo < 0 || mo > 11 || d < 1 || d > 31) return null;
  // Bank times are Lagos time (UTC+1, no DST).
  const t = Date.UTC(y, mo, d, hh - 1, mi);
  return Number.isFinite(t) ? new Date(t) : null;
}

function payerFrom(narr, t) {
  const direct = field(t, ['Sender Name', 'Sender', 'Originator', 'From']);
  if (direct && /[A-Za-z]{2,}/.test(direct) && !/^\+?\d+$/.test(direct)) return direct.replace(/\s{2,}/g, ' ').slice(0, 80);
  if (!narr) return null;
  const m = /(?:TRF|TRANSFER|TFR)?\s*(?:FROM|FRM|BY)[:\s]+([A-Z][A-Z .'\-]{2,60}?)(?=\s*(?:TO\b|\/|-|\||\bMDS|\bREF|$))/i.exec(narr);
  if (m) return m[1].trim();
  // NIP/JOHN DOE/xxx style narrations: the segment that looks like a name.
  const seg = narr.split(/[\/|]/).map((x) => x.trim()).find((x) => /^[A-Za-z][A-Za-z .'\-]{3,60}$/.test(x) && x.split(/\s+/).length >= 2 && !/^(NIP|TRF|TRANSFER|MOBILE|USSD|POS|WEB|INTERNET)\b/i.test(x));
  return seg || null;
}

/**
 * Every different amount written in an alert, leaving out the account balance. The sender of a transfer chooses its description, so
 * "CR: NGN120,000.00" typed there on a ₦100 transfer looks just like the bank's own words. An alert that mentions more than one
 * amount can therefore never be trusted to say which one arrived.
 */
function amountsIn(t) {
  const noBal = t.replace(/\b(?:Bal(?:ance)?|Charges?|Fees?|VAT|Stamp duty)\.?[ \t]*[:=\-]?[ \t]*(?:NGN|N)?[ \t]?[\d,]+(?:\.\d{1,2})?/gi, ' ');
  const out = new Set();
  for (const m of noBal.matchAll(/(?<![A-Za-z])(?:NGN|N)\s?:?\s?(\d[\d,]*(?:\.\d{1,2})?)|(?<![\d.,])(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+\.\d{2})(?!\.?\d)/gi)) {
    const v = parseFloat((m[1] || m[2]).replace(/,/g, ''));
    if (Number.isFinite(v) && v > 0) out.add(v);
  }
  return [...out];
}

/** Parse one bank alert (SMS text or email body, any Nigerian bank format). */
function parseAlert(text) {
  const t = normalize(text);
  const crKey = field(t, ['CR', 'Credit']);
  const drKey = field(t, ['DR', 'Debit']);
  const type = field(t, ['Transaction Type', 'Txn', 'Type']) || '';
  let direction = 'unknown';
  if ((crKey && money(crKey)) || /credit/i.test(type) || /\b(?:NGN|N)\s?[\d,]+(?:\.\d{2})?\s*CR\b/i.test(t) || /\bhas been credited\b|\bcredit alert\b|\bcredited with\b/i.test(t) || /^\s*(?:credit|cr)(?:\s+alert)?\s*$/im.test(t)) direction = 'credit';
  if ((drKey && money(drKey)) || /debit/i.test(type) || /\b(?:NGN|N)\s?[\d,]+(?:\.\d{2})?\s*DR\b/i.test(t) || /\bhas been debited\b|\bdebit alert\b|\bdebited with\b/i.test(t) || /^\s*(?:debit|dr)(?:\s+alert)?\s*$/im.test(t)) direction = direction === 'credit' && !(drKey && money(drKey)) && !/debit/i.test(type) ? 'credit' : 'debit';
  let amount = money(crKey) || money(drKey) || money(field(t, ['Amt', 'Amount']));
  if (!amount) { // first money figure that is not a balance
    const noBal = t.replace(/(?:Avail(?:able)?\s*)?Bal(?:ance)?\s*[:=\-]?\s*(?:NGN|N)?\s?[\d,]+(?:\.\d{1,2})?/gi, ' ');
    amount = money(noBal);
  }
  // More than one amount: take the smallest (never credits too much) and leave it for a person to check.
  const all = amountsIn(t);
  if (amount && !all.includes(amount)) all.push(amount);
  const ambiguous = all.length > 1;
  if (ambiguous) amount = Math.min(...all);
  const narration = field(t, ['Narration', 'Narr', 'Description', 'Desc', 'Des', 'Remarks', 'Remark', 'Details', 'Purpose']);
  const reference = field(t, ['Transaction Reference', 'Transaction Ref', 'Trans Ref', 'Session ID', 'SessionID', 'Reference', 'Ref']);
  const acct = field(t, ['Account Number', 'Account No', 'Acct', 'Acc', 'A/C', 'Ac', 'Account']);
  const acctLoose = acct || (/\b(?:Acct|Account|Acc|A\/C)\.?\s*(?:No\.?|Number)?\s*([*xX\d]{4,})/i.exec(t) || [])[1];
  const account_hint = acctLoose ? (acctLoose.match(/\d{3,4}(?=\D*$)/) || [null])[0] : null;
  const dateStr = field(t, ['DT', 'Date', 'Value Date']) || '';
  const timeStr = field(t, ['Time']) || '';
  const txn_at = parseDate(`${dateStr} ${timeStr}`) || parseDate(t);
  return {
    direction, amount, ambiguous, narration: narration ? narration.slice(0, 300) : null, reference: reference ? reference.replace(/\s+/g, '').slice(0, 80) : null,
    payer: payerFrom(narration, t), account_hint, txn_at, student_code: studentCode(narration) || studentCode(t), text: t,
  };
}

// ───────────────────────── Statement CSV ─────────────────────────
function csvRows(text) {
  const rows = []; let row = [], cur = '', q = false;
  const s = String(text).replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) { if (ch === '"') { if (s[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',' || ch === ';' || ch === '\t') { row.push(cur.trim()); cur = ''; }
    else if (ch === '\n') { row.push(cur.trim()); rows.push(row); row = []; cur = ''; }
    else if (ch !== '\r') cur += ch;
  }
  if (cur || row.length) { row.push(cur.trim()); rows.push(row); }
  return rows.filter((r) => r.some((c) => c));
}
/** Parse a bank statement export into credit entries. Returns null if it doesn't look like a statement. */
function parseStatement(text) {
  const rows = csvRows(text);
  const hi = rows.findIndex((r) => r.some((c) => /credit|deposit|money in|lodg|amount/i.test(c)) && r.some((c) => /narration|description|details|remark|particular|transaction/i.test(c)));
  if (hi < 0) return null;
  const h = rows[hi].map((c) => c.toLowerCase());
  const col = (re) => h.findIndex((c) => re.test(c));
  const ci = { date: col(/^(trans(action)?\s*)?date|posted|value date|txn date/), narr: col(/narration|description|details|remark|particular/), credit: col(/credit|deposit|money in|lodg|^cr\b/), debit: col(/debit|withdraw|money out|^dr\b/), amount: col(/^amount/), type: col(/^type|dr\/cr|cr\/dr/), ref: col(/ref|session/) };
  const out = [];
  for (const r of rows.slice(hi + 1)) {
    let amt = ci.credit >= 0 ? money('NGN ' + (r[ci.credit] || '')) : null;
    if (!amt && ci.amount >= 0 && ci.type >= 0 && /c/i.test(r[ci.type] || '')) amt = money('NGN ' + r[ci.amount]);
    if (!amt && ci.amount >= 0 && ci.credit < 0 && ci.type < 0 && !/^-/.test(r[ci.amount] || '')) amt = money('NGN ' + r[ci.amount]);
    if (!amt) continue;
    const narration = (r[ci.narr] || '').slice(0, 300);
    out.push({ direction: 'credit', amount: amt, narration, reference: ci.ref >= 0 ? (r[ci.ref] || '').replace(/\s+/g, '').slice(0, 80) || null : null,
      payer: payerFrom(narration, ''), account_hint: null, txn_at: parseDate(r[ci.date] || ''), student_code: studentCode(narration), text: r.join(' | ') });
  }
  return out;
}

// ───────────────────────── Matching & confirming ─────────────────────────
const tokens = (s) => new Set(String(s || '').toUpperCase().replace(/[^A-Z ]/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !['TRF', 'FROM', 'NIP', 'TRANSFER', 'MOBILE', 'THE', 'AND', 'FOR', 'MDS'].includes(w)));
const nameScore = (a, b) => { const A = tokens(a), B = tokens(b); let n = 0; for (const w of A) if (B.has(w)) n++; return n; };

function fingerprint(p, source) {
  const base = p.reference ? `ref|${p.reference.toUpperCase()}|${p.amount}`
    : `${source === 'statement' ? 'st' : 'al'}|${p.amount}|${p.txn_at ? p.txn_at.toISOString().slice(0, 16) : ''}|${normalize(p.narration || p.text).toUpperCase().replace(/\s+/g, ' ').slice(0, 120)}`;
  return crypto.createHash('sha256').update(base).digest('hex');
}

/** Confirm a payment on the strength of a bank alert (system confirmation — bank-proven, so also reconciled). */
async function confirmFromAlert(c, payment, alert) {
  const seq = (await c.one(`SELECT nextval('receipt_no_seq') AS n`)).n;
  const receipt_no = `MR-${String(seq).padStart(6, '0')}`;
  const flags = payment.flags.filter((f) => f !== 'no_proof'); // the bank alert is the proof
  const r = await c.one(
    `UPDATE payments SET status='confirmed', receipt_no=$2, confirmed_at=now(), reconciled_at=now(), confirm_source='bank_alert',
            bank_alert_id=$3, flags=$4, bank_reference=COALESCE(bank_reference, $5), payer_name=COALESCE(payer_name, $6)
      WHERE id=$1 AND status='pending' RETURNING *`,
    [payment.id, receipt_no, alert.id, flags, alert.reference, alert.payer]);
  if (!r) return null;
  await c.query(`UPDATE bank_alerts SET status='matched', payment_id=$2, student_id=$3, updated_at=now() WHERE id=$1`, [alert.id, r.id, r.student_id]);
  await c.query(`UPDATE student_profiles SET training_status='in_training' WHERE user_id=$1 AND training_status='enrolled'`, [r.student_id]);
  await audit.log(null, 'payment.auto_confirmed', 'payment', r.id, { receipt_no, amount: r.amount, student_id: r.student_id, bank_alert_id: alert.id, bank_reference: alert.reference, source: alert.source }, c);
  await notify({ user: r.student_id }, { title: 'Payment received', body: `${ngn(r.amount)} arrived in the school account and was confirmed automatically. Receipt ${receipt_no} is ready.`, kind: 'payment', link: '#/pay' }, c);
  return r;
}

async function createBankPayment(c, studentId, alert) {
  const s = await getSettings(c);
  const flags = [];
  if (alert.amount > (s.policy.large_payment_threshold || Infinity)) flags.push('large');
  const bal = await c.one(`SELECT balance FROM student_balances WHERE student_id=$1`, [studentId]);
  if (bal && alert.amount > Math.max(0, bal.balance)) flags.push('overpayment');
  if (alert.reference && await c.one(`SELECT 1 FROM payments WHERE lower(bank_reference)=lower($1) AND status <> 'rejected'`, [alert.reference])) flags.push('duplicate_reference');
  return c.one(
    `INSERT INTO payments (student_id, amount, method, paid_on, payer_name, bank_reference, purpose, flags, submitted_via, note)
     VALUES ($1,$2,'transfer',COALESCE(($3::timestamptz AT TIME ZONE $7)::date, (now() AT TIME ZONE $7)::date),$4,$5,'Bank transfer',$6,'bank','Detected from bank alert') RETURNING *`,
    [studentId, alert.amount, alert.txn_at, alert.payer, alert.reference, flags, db.TZ]);
}

/**
 * Try to match one unmatched credit alert to a student and confirm.
 * Order: Student ID in the narration → the student's pending report with that amount (else a new payment);
 * otherwise a unique pending report with the same amount and a matching payer name.
 * Confirms by itself only for alerts from the live feed while it is on, or pasted in by the CEO (trusted). Text that
 * staff paste in could be made up, so it waits, and only the CEO (by) can confirm it.
 */
async function matchAlert(alertId, { studentId = null, by = null, trusted = false } = {}) {
  const s = await getSettings();
  const result = await db.tx(async (c) => {
    const a = await c.one(`SELECT * FROM bank_alerts WHERE id=$1 FOR UPDATE`, [alertId]);
    if (!a || a.status !== 'unmatched' || a.direction !== 'credit' || !a.amount) return null;
    let sid = studentId;
    if (!sid && a.student_code) sid = (await c.one(`SELECT user_id FROM student_profiles WHERE upper(student_code)=upper($1)`, [a.student_code]))?.user_id || null;
    let pay = null;
    if (sid) {
      pay = await c.one(`SELECT * FROM payments WHERE student_id=$1 AND status='pending' AND method='transfer' AND amount=$2 AND bank_alert_id IS NULL
                         ORDER BY created_at LIMIT 1 FOR UPDATE`, [sid, a.amount]);
    } else {
      const cands = await c.many(
        `SELECT p.*, u.full_name FROM payments p JOIN users u ON u.id=p.student_id
          WHERE p.status='pending' AND p.method='transfer' AND p.amount=$1 AND p.bank_alert_id IS NULL AND p.created_at > now() - interval '10 days'`, [a.amount]);
      const scored = cands.map((p) => ({ p, n: Math.max(nameScore(a.payer || a.narration, p.payer_name), nameScore(a.payer || a.narration, p.full_name)) }));
      const named = scored.filter((x) => x.n >= 1).sort((x, y) => y.n - x.n);
      if (named.length === 1 || (named.length > 1 && named[0].n > named[1].n)) pay = named[0].p;
      else if (cands.length === 1 && !a.payer) pay = cands[0];
      if (pay) sid = pay.student_id;
    }
    if (!sid) return { matched: false };
    const live = s.bank_feed.enabled && ['sms', 'email'].includes(a.source);
    if (!by && !(s.bank_feed.auto_confirm && (live || trusted))) { // matched, but a person must press confirm
      await c.query(`UPDATE bank_alerts SET student_id=$2, note='Matched — waiting for the CEO to confirm', updated_at=now() WHERE id=$1`, [a.id, sid]);
      return { matched: true, confirmed: false };
    }
    if (by && by.role !== 'ceo') { // the same limits as pressing Confirm on a payment
      if (!['sms', 'email'].includes(a.source)) throw forbidden('This alert was pasted in by hand, so only the CEO can confirm it.');
      if (pay && pay.submitted_by === by.id) throw forbidden('You recorded this payment, so someone else must confirm it.');
      if (a.amount > (s.policy.large_payment_threshold || Infinity)) throw forbidden(`Payments above ${ngn(s.policy.large_payment_threshold)} must be confirmed by the CEO.`);
    }
    if (!pay) pay = await createBankPayment(c, sid, a);
    const r = await confirmFromAlert(c, pay, a);
    if (by && r) {
      await c.query(`UPDATE bank_alerts SET handled_by=$2 WHERE id=$1`, [a.id, by.id]);
      await c.query(`UPDATE payments SET confirmed_by=$2 WHERE id=$1`, [r.id, by.id]);
      r.confirmed_by = by.id;
    }
    return { matched: true, confirmed: !!r, payment: r };
  });
  if (result?.payment) await require('./certs').autoIssue(result.payment.student_id);
  return result;
}

const CHECK_NOTE = 'This alert mentions more than one amount, so it was not confirmed automatically. Check the real amount in the bank app before assigning it.';
/** A student/staff just reported a transfer: see if the bank already told us about it. */
async function matchPayment(paymentId) {
  const p = await db.one(`SELECT p.*, sp.student_code, u.full_name FROM payments p JOIN student_profiles sp ON sp.user_id=p.student_id JOIN users u ON u.id=p.student_id WHERE p.id=$1`, [paymentId]);
  if (!p || p.status !== 'pending' || p.method !== 'transfer') return null;
  const alerts = await db.many(`SELECT * FROM bank_alerts WHERE status='unmatched' AND direction='credit' AND amount=$1 AND note IS DISTINCT FROM $2 AND received_at > now() - interval '14 days' ORDER BY received_at`, [p.amount, CHECK_NOTE]);
  const byCode = alerts.find((a) => a.student_code && a.student_code.toUpperCase() === p.student_code.toUpperCase());
  const byName = alerts.filter((a) => !a.student_code && Math.max(nameScore(a.payer || a.narration, p.payer_name), nameScore(a.payer || a.narration, p.full_name)) >= 1);
  const hit = byCode || (byName.length === 1 ? byName[0] : null);
  if (!hit) return null;
  return matchAlert(hit.id, { studentId: p.student_id });
}

/**
 * Store an incoming alert (deduplicated) and try to match it.
 * meta: { source, sender, ip, raw }
 */
async function ingest(parsed, meta) {
  const s = await getSettings();
  const fp = fingerprint(parsed, meta.source);
  let status = 'unmatched', note = null, twinId = null, twinOf = null;
  if (parsed.direction !== 'credit' || !parsed.amount) { status = 'ignored'; note = parsed.direction === 'debit' ? 'Debit (money out)' : 'Not a credit alert'; }
  const acct = String(s.bank.account_number || '');
  if (status === 'unmatched' && parsed.account_hint && acct && !acct.endsWith(parsed.account_hint)) { status = 'rejected'; note = `Alert is for account ending ${parsed.account_hint}, not the school account`; }
  // Statement rows for a transaction we already saw by SMS/email: reconcile instead of double counting.
  if (meta.source === 'statement' && status === 'unmatched') {
    const twin = await db.one(
      `SELECT * FROM bank_alerts WHERE source <> 'statement' AND direction='credit' AND amount=$1 AND status IN ('matched','unmatched') AND statement_seen_at IS NULL
          AND ($2::text IS NULL OR reference IS NULL OR upper(reference)=upper($2))
          AND ($3::timestamptz IS NULL OR txn_at IS NULL OR abs(extract(epoch FROM (txn_at - $3::timestamptz))) < 172800)
          AND ($4::text IS NULL OR student_code IS NULL OR upper(student_code)=upper($4))
        ORDER BY received_at LIMIT 1`, [parsed.amount, parsed.reference, parsed.txn_at, parsed.student_code]);
    if (twin) { status = 'duplicate'; note = `Same transaction as alert #${twin.id}`; twinId = twin.id; }
  }
  const row = await db.tx(async (c) => {
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['bank-alert|' + parsed.amount]); // two reports arriving together are handled one after the other
    if (await c.one('SELECT 1 FROM bank_alerts WHERE fingerprint=$1', [fp])) return null; // the very same message again
    let replacedId = null;
    // The same transfer can be reported by both the SMS forwarder and the email script, in different words: count it once.
    if (status === 'unmatched' && ['sms', 'email'].includes(meta.source)) {
      const twin = await c.one(
        `SELECT a.id, a.status, a.student_code FROM bank_alerts a WHERE a.source = $1 AND a.direction='credit' AND a.amount=$2 AND a.status IN ('matched','unmatched')
            AND a.received_at > now() - interval '3 hours' AND ($3::timestamptz IS NULL OR a.txn_at IS NULL OR abs(extract(epoch FROM (a.txn_at - $3::timestamptz))) <= 86400)
            AND ($4::text IS NULL OR a.student_code IS NULL OR upper(a.student_code)=upper($4)) AND ($5::text IS NULL OR a.reference IS NULL OR upper(a.reference)=upper($5))
            AND NOT EXISTS (SELECT 1 FROM bank_alerts x WHERE x.twin_of = a.id AND x.source = $6)
          ORDER BY a.received_at LIMIT 1`, [meta.source === 'sms' ? 'email' : 'sms', parsed.amount, parsed.txn_at, parsed.student_code, parsed.reference, meta.source]);
      // When only the newer report names the student, it replaces the waiting one.
      const replaced = twin && twin.status === 'unmatched' && parsed.student_code && !twin.student_code
        && await c.one(`UPDATE bank_alerts SET status='duplicate', note='Same transfer as a newer alert that names the student', updated_at=now() WHERE id=$1 AND status='unmatched' RETURNING id`, [twin.id]);
      if (replaced) replacedId = twin.id;
      else if (twin) { status = 'duplicate'; note = `Same transaction as alert #${twin.id}`; twinOf = twin.id; }
    }
    if (status === 'unmatched' && parsed.ambiguous) note = CHECK_NOTE;
    const r = await c.one(
      `INSERT INTO bank_alerts (source, sender, raw, fingerprint, direction, amount, narration, reference, payer, account_hint, txn_at, student_code, status, note, ip, twin_of)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) ON CONFLICT (fingerprint) DO NOTHING RETURNING *`,
      [meta.source, meta.sender || null, String(meta.raw || parsed.text).slice(0, 8000), fp, parsed.direction, parsed.amount, parsed.narration, parsed.reference,
        parsed.payer, parsed.account_hint, parsed.txn_at, parsed.student_code, status, note, meta.ip || null, twinId || twinOf]);
    if (r && replacedId) await c.query('UPDATE bank_alerts SET twin_of=$2 WHERE id=$1', [replacedId, r.id]);
    return r;
  });
  if (!row) return { duplicate: true };
  if (twinId) await db.query(`UPDATE bank_alerts SET statement_seen_at=now(), updated_at=now() WHERE id=$1`, [twinId]);
  if (status === 'rejected') {
    await notify({ role: 'ceo' }, { title: 'Bank alert rejected', body: `${note}. If this keeps happening, someone may be sending fake alerts.`, kind: 'alert', link: '#/payments?tab=bank' });
  }
  if (status !== 'unmatched') return { id: row.id, status };
  if (parsed.ambiguous) {
    await notify({ roles: ['receptionist', 'admin', 'ceo'] }, { title: 'Check this bank alert', body: 'A bank alert mentions more than one amount. Someone may be trying to make a small transfer look bigger. Compare it with the bank app before assigning it.', kind: 'alert', link: '#/payments?tab=bank' });
    return { id: row.id, status: 'unmatched', needs_check: true };
  }
  const m = await matchAlert(row.id, { trusted: meta.trusted === true });
  if (!m?.matched) {
    await notify({ roles: ['receptionist', 'admin'] }, { title: 'Payment needs a student', body: `${ngn(row.amount)} arrived${row.payer ? ' from ' + row.payer : ''} without a Student ID. Assign it to the right student.`, kind: 'payment', link: '#/payments?tab=bank' });
  }
  return { id: row.id, status: m?.confirmed ? 'matched' : 'unmatched', payment_id: m?.payment?.id || null, receipt_no: m?.payment?.receipt_no || null };
}

/**
 * After a statement import: alerts that confirmed payments inside the statement's date range but are NOT on the
 * statement are suspicious (a forged SMS/email would look exactly like this). Flag the payments and tell the CEO.
 */
async function reconcileStatement(fromAt, toAt) {
  if (!fromAt || !toAt) return [];
  const missing = await db.many(
    `SELECT a.id, a.amount, a.payer, a.txn_at, a.payment_id, p.receipt_no, u.full_name AS student_name
       FROM bank_alerts a LEFT JOIN payments p ON p.id=a.payment_id LEFT JOIN users u ON u.id=a.student_id
      WHERE a.source IN ('sms','email') AND a.direction='credit' AND a.status='matched' AND a.statement_seen_at IS NULL
        AND a.txn_at BETWEEN $1::timestamptz - interval '1 hour' AND $2::timestamptz + interval '1 hour'
      ORDER BY a.txn_at`, [fromAt, toAt]);
  for (const m of missing) {
    if (m.payment_id) await db.query(`UPDATE payments SET flags = array_append(flags, 'not_on_statement') WHERE id=$1 AND NOT ('not_on_statement' = ANY(flags))`, [m.payment_id]);
    await db.query(`UPDATE bank_alerts SET note='Not found on the bank statement — check this payment', updated_at=now() WHERE id=$1`, [m.id]);
  }
  if (missing.length) {
    const total = missing.reduce((n, m) => n + Number(m.amount), 0);
    await notify({ role: 'ceo' }, { title: 'Payments missing from bank statement', body: `${missing.length} auto-confirmed payment(s) totalling ${ngn(total)} are not on the statement you imported. Check them now.`, kind: 'alert', link: '#/payments?tab=bank' });
    await audit.log(null, 'bankfeed.not_on_statement', 'bank_alert', null, { count: missing.length, total, ids: missing.map((m) => m.id) });
  }
  return missing;
}

const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
function tokenOk(given, s) {
  if (!given || !s.bank_feed?.token_hash) return false;
  const a = Buffer.from(hashToken(given)), b = Buffer.from(s.bank_feed.token_hash);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function senderAllowed(sender, s) {
  const list = (s.bank_feed?.allowed_senders || []).map((x) => String(x).toLowerCase().trim()).filter(Boolean);
  if (!list.length) return true;
  const v = String(sender || '').toLowerCase();
  return list.some((x) => v.includes(x));
}

module.exports = { normalize, parseAlert, parseStatement, ingest, reconcileStatement, matchAlert, matchPayment, hashToken, tokenOk, senderAllowed, studentCode };
