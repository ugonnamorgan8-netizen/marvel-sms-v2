// Server-side PDF generation (receipts, statements, reports, certificates).
const pk = require('./pdfkit'); // see pdfkit.js (ESM-safe loader)
const path = require('path');
const fs = require('fs');

const LOGO = path.join(__dirname, '..', 'public', 'icons', 'logo-400.jpg');
const BRAND = '#D6246E';
const INK = '#111827';
const MUTED = '#6B7280';

const ngn = (n) => 'NGN ' + Number(n || 0).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtDate = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Africa/Lagos' }) : '—');

function start(res, filename, opts = {}) {
  const doc = new pk.PDFDocument({ size: 'A4', margin: 40, bufferPages: true, ...opts });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${filename.replace(/[^\w.-]/g, '_')}"`);
  doc.pipe(res);
  return doc;
}

function header(doc, school, title, subtitle) {
  if (fs.existsSync(LOGO)) doc.image(LOGO, 40, 32, { width: 54 });
  doc.fillColor(INK).font('Helvetica-Bold').fontSize(15).text(school.name, 104, 36);
  doc.font('Helvetica').fontSize(8.5).fillColor(MUTED)
    .text([school.address, school.phone, school.email].filter(Boolean).join('  ·  ') || school.tagline || '', 104, 55, { width: 440 });
  doc.moveTo(40, 96).lineTo(555, 96).lineWidth(2).strokeColor(BRAND).stroke();
  doc.fillColor(INK).font('Helvetica-Bold').fontSize(13).text(title, 40, 108);
  if (subtitle) doc.font('Helvetica').fontSize(9).fillColor(MUTED).text(subtitle, 40, 126);
  doc.y = subtitle ? 146 : 132;
  doc.x = 40;
}

function footer(doc) {
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    doc.font('Helvetica').fontSize(7.5).fillColor(MUTED).text(
      `Generated ${new Date().toLocaleString('en-GB', { timeZone: 'Africa/Lagos' })} · Marvel SMS · Page ${i + 1} of ${range.count}`,
      40, 810, { width: 515, align: 'center', lineBreak: false }
    );
  }
}

/**
 * columns: [{ label, key, width, align, fmt }]
 */
function table(doc, columns, rows, { zebra = true } = {}) {
  const x0 = 40;
  const total = columns.reduce((a, c) => a + c.width, 0);
  const scale = 515 / total;
  const cols = columns.map((c) => ({ ...c, w: c.width * scale }));
  const drawHead = () => {
    let x = x0;
    doc.rect(x0, doc.y, 515, 18).fill('#F3F4F6');
    const y = doc.y + 5;
    doc.fillColor(INK).font('Helvetica-Bold').fontSize(8);
    for (const c of cols) {
      doc.text(c.label, x + 4, y, { width: c.w - 8, align: c.align || 'left', lineBreak: false });
      x += c.w;
    }
    doc.y = y + 15;
  };
  drawHead();
  doc.font('Helvetica').fontSize(8);
  rows.forEach((r, i) => {
    const cells = cols.map((c) => {
      const v = c.fmt ? c.fmt(r[c.key], r) : r[c.key];
      return v === null || v === undefined || v === '' ? '—' : String(v);
    });
    const hgt = Math.max(16, ...cells.map((t, j) => doc.heightOfString(t, { width: cols[j].w - 8 }) + 7));
    if (doc.y + hgt > 790) {
      doc.addPage();
      doc.y = 40;
      drawHead();
      doc.font('Helvetica').fontSize(8);
    }
    const y = doc.y;
    if (zebra && i % 2) doc.rect(x0, y, 515, hgt).fill('#FAFAFB');
    let x = x0;
    doc.fillColor(INK);
    cells.forEach((t, j) => {
      doc.text(t, x + 4, y + 4, { width: cols[j].w - 8, align: cols[j].align || 'left' });
      x += cols[j].w;
    });
    doc.y = y + hgt;
  });
  if (!rows.length) doc.fillColor(MUTED).text('No records for this period.', x0 + 4, doc.y + 6);
  doc.x = x0;
  doc.moveDown(0.8);
}

function kv(doc, pairs, { cols = 2 } = {}) {
  const w = 515 / cols;
  let y = doc.y;
  pairs.forEach(([k, v], i) => {
    const col = i % cols;
    if (col === 0 && i > 0) y += 30;
    doc.font('Helvetica').fontSize(7.5).fillColor(MUTED).text(k.toUpperCase(), 40 + col * w, y, { width: w - 10 });
    doc.font('Helvetica-Bold').fontSize(10).fillColor(INK).text(v == null || v === '' ? '—' : String(v), 40 + col * w, y + 10, { width: w - 10 });
  });
  doc.y = y + 36;
  doc.x = 40;
}

function sectionTitle(doc, t) {
  if (doc.y > 740) doc.addPage(), (doc.y = 40);
  doc.font('Helvetica-Bold').fontSize(10.5).fillColor(BRAND).text(t, 40, doc.y);
  doc.moveDown(0.4);
}

function receipt(res, { school, bank, p }) {
  const doc = start(res, `receipt-${p.receipt_no}.pdf`);
  header(doc, school, 'Payment Receipt', `Receipt No. ${p.receipt_no}`);
  kv(doc, [
    ['Student', p.student_name], ['Student ID', p.student_code],
    ['Amount paid', ngn(p.amount)], ['Payment method', p.method.toUpperCase()],
    ['Date paid', fmtDate(p.paid_on)], ['Bank reference', p.bank_reference],
    ['Purpose', p.purpose || 'Training fees'], ['Confirmed by', `${p.confirmed_by_name || '—'} on ${fmtDate(p.confirmed_at)}`],
    ['Balance after payment', ngn(p.balance)], ['Paid into', bank.account_number ? `${bank.bank_name} · ${bank.account_number}` : '—'],
  ]);
  doc.moveDown(1);
  doc.roundedRect(40, doc.y, 515, 46, 6).lineWidth(1).strokeColor(BRAND).stroke();
  doc.font('Helvetica-Bold').fontSize(18).fillColor(BRAND).text(ngn(p.amount), 40, doc.y + 14, { width: 515, align: 'center' });
  doc.moveDown(3);
  doc.font('Helvetica').fontSize(8).fillColor(MUTED).text(
    'This receipt is system-generated and only valid if the receipt number can be verified in Marvel SMS. ' +
    'Every receipt number is issued once, in sequence, and cannot be edited.', { width: 515, align: 'center' });
  footer(doc);
  doc.end();
}

function statement(res, { school, s, charges, payments, sessions, attempts }) {
  const doc = start(res, `statement-${s.student_code}.pdf`);
  header(doc, school, 'Student Statement', `${s.full_name} · ${s.student_code}`);
  kv(doc, [
    ['Course', s.course_name], ['Instructor', s.instructor_name],
    ['Start date', fmtDate(s.start_date)], ['Expected end', fmtDate(s.expected_end_date)],
    ['Verified lessons', `${s.sessions_verified || 0} / ${s.sessions_required || '—'}`], ['Training status', s.training_status],
    ['Total charged', ngn(s.total_charged)], ['Total paid', ngn(s.total_paid)],
    ['Balance', ngn(s.balance)], ['Best CBT score', s.best_score != null ? `${s.best_score}%` : '—'],
  ]);
  sectionTitle(doc, 'Charges');
  table(doc, [
    { label: 'Date', key: 'created_at', width: 80, fmt: fmtDate },
    { label: 'Description', key: 'description', width: 260 },
    { label: 'Status', key: 'status', width: 80 },
    { label: 'Amount', key: 'amount', width: 100, align: 'right', fmt: ngn },
  ], charges);
  sectionTitle(doc, 'Payments');
  table(doc, [
    { label: 'Date', key: 'paid_on', width: 80, fmt: fmtDate },
    { label: 'Receipt', key: 'receipt_no', width: 80 },
    { label: 'Method', key: 'method', width: 70 },
    { label: 'Status', key: 'status', width: 80 },
    { label: 'Amount', key: 'amount', width: 100, align: 'right', fmt: ngn },
  ], payments);
  sectionTitle(doc, 'Lessons');
  table(doc, [
    { label: 'Date', key: 'scheduled_at', width: 80, fmt: fmtDate },
    { label: 'Topic', key: 'topic', width: 200 },
    { label: 'Status', key: 'status', width: 80 },
    { label: 'Verified', key: 'student_confirmed_at', width: 70, fmt: (v) => (v ? 'Yes' : 'No') },
    { label: 'Rating', key: 'skill_rating', width: 50 },
  ], sessions);
  sectionTitle(doc, 'CBT attempts');
  table(doc, [
    { label: 'Date', key: 'submitted_at', width: 90, fmt: fmtDate },
    { label: 'Exam', key: 'title', width: 230 },
    { label: 'Score', key: 'percent', width: 80, fmt: (v) => (v == null ? '—' : v + '%') },
    { label: 'Result', key: 'passed', width: 80, fmt: (v) => (v ? 'PASS' : 'FAIL') },
  ], attempts);
  footer(doc);
  doc.end();
}

function report(res, { school, title, subtitle, summary = [], sections = [] }) {
  const doc = start(res, `${title}.pdf`, sections.some((s) => s.landscape) ? {} : {});
  header(doc, school, title, subtitle);
  if (summary.length) kv(doc, summary, { cols: 3 });
  for (const s of sections) {
    sectionTitle(doc, s.title);
    table(doc, s.columns, s.rows);
  }
  footer(doc);
  doc.end();
}

function certificate(res, { school, c }) {
  const doc = start(res, `certificate-${c.certificate_no}.pdf`, { size: 'A4', layout: 'landscape', margin: 0 });
  const W = 842, H = 595;
  doc.rect(0, 0, W, H).fill('#FFFFFF');
  doc.rect(18, 18, W - 36, H - 36).lineWidth(3).strokeColor(BRAND).stroke();
  doc.rect(28, 28, W - 56, H - 56).lineWidth(0.8).strokeColor(INK).stroke();
  if (fs.existsSync(LOGO)) doc.image(LOGO, W / 2 - 40, 50, { width: 80 });
  doc.font('Helvetica-Bold').fontSize(13).fillColor(INK).text(school.name.toUpperCase(), 0, 140, { width: W, align: 'center', characterSpacing: 2 });
  doc.font('Times-Bold').fontSize(36).fillColor(BRAND).text('Certificate of Completion', 0, 170, { width: W, align: 'center' });
  doc.font('Helvetica').fontSize(12).fillColor(MUTED).text('This is to certify that', 0, 230, { width: W, align: 'center' });
  doc.font('Times-BoldItalic').fontSize(34).fillColor(INK).text(c.name_on_certificate, 0, 255, { width: W, align: 'center' });
  doc.moveTo(W / 2 - 200, 300).lineTo(W / 2 + 200, 300).lineWidth(0.8).strokeColor(MUTED).stroke();
  doc.font('Helvetica').fontSize(12).fillColor(INK).text(
    `has successfully completed the ${c.course_name || 'driver training'} programme, including practical driving lessons and the theory (CBT) examination.`,
    150, 318, { width: W - 300, align: 'center' });
  doc.fontSize(10).fillColor(MUTED);
  doc.text(`Certificate No: ${c.certificate_no}`, 70, 470);
  doc.text(`Date issued: ${fmtDate(c.approved_at || c.created_at)}`, 70, 486);
  doc.text(`Student ID: ${c.student_code}`, 70, 502);
  doc.moveTo(W - 300, 490).lineTo(W - 80, 490).lineWidth(0.8).strokeColor(INK).stroke();
  doc.font('Helvetica-Bold').fillColor(INK).text(c.approved_by_name || 'Director', W - 300, 496, { width: 220, align: 'center' });
  doc.font('Helvetica').fillColor(MUTED).text('Authorised signature', W - 300, 510, { width: 220, align: 'center' });
  doc.end();
}

module.exports = { receipt, statement, report, certificate, ngn, fmtDate };
