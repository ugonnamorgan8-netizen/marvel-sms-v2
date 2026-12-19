// Certificate engine: versioned designs (templates), PDF rendering with a QR verification code,
// and automatic issue the moment a student becomes eligible.
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const pk = require('./pdfkit'); // see pdfkit.js (ESM-safe loader)
const QRCode = require('qrcode');
const db = require('./db');
const audit = require('./audit');
const { getSettings, notify, studentSummaries, eligibility } = require('./services');

const FONT_DIR = path.join(__dirname, '..', 'public', 'fonts');
const LOGO = path.join(__dirname, '..', 'public', 'icons', 'logo-400.jpg');

/** Fonts available to designs. Files live in /public/fonts so the browser editor previews the same faces. */
const FONTS = {
  helvetica: { pdf: 'Helvetica', label: 'Sans' },
  'helvetica-bold': { pdf: 'Helvetica-Bold', label: 'Sans bold' },
  times: { pdf: 'Times-Roman', label: 'Serif' },
  'times-bold': { pdf: 'Times-Bold', label: 'Serif bold' },
  'times-italic': { pdf: 'Times-Italic', label: 'Serif italic' },
  'times-bolditalic': { pdf: 'Times-BoldItalic', label: 'Serif bold italic' },
  greatvibes: { file: 'GreatVibes-Regular.ttf', label: 'Great Vibes (script)' },
  pinyon: { file: 'PinyonScript-Regular.ttf', label: 'Pinyon Script' },
  allura: { file: 'Allura-Regular.ttf', label: 'Allura (script)' },
  cinzel: { file: 'Cinzel.ttf', label: 'Cinzel (classic caps)' },
  playfair: { file: 'PlayfairDisplaySC-Regular.ttf', label: 'Playfair SC' },
  'playfair-bold': { file: 'PlayfairDisplaySC-Bold.ttf', label: 'Playfair SC bold' },
};
const PAGE = { landscape: [841.89, 595.28], portrait: [595.28, 841.89] };
const PLACEHOLDERS = ['name', 'course', 'date', 'completed', 'certificate_no', 'student_code', 'school', 'signatory'];

/** The built-in design (used until the CEO/developer uploads their own). Coordinates are % of the page. */
const DEFAULT_LAYOUT = {
  orientation: 'landscape',
  frame: 'classic', // vector border; set to 'none' when a background image carries the design
  elements: [
    { type: 'logo', x: 50, y: 8.5, w: 9.5 },
    { type: 'text', text: '{school}', x: 50, y: 23.5, w: 80, size: 13, font: 'helvetica-bold', color: '#111827', align: 'center', spacing: 2, upper: true },
    { type: 'text', text: 'Certificate of Completion', x: 50, y: 28.5, w: 90, size: 38, font: 'cinzel', color: '#D6246E', align: 'center' },
    { type: 'text', text: 'This is to certify that', x: 50, y: 39, w: 80, size: 12, font: 'helvetica', color: '#6B7280', align: 'center' },
    { type: 'text', text: '{name}', x: 50, y: 42.5, w: 90, size: 44, font: 'greatvibes', color: '#111827', align: 'center', key: 'name' },
    { type: 'line', x: 50, y: 53, w: 50, color: '#9CA3AF' },
    { type: 'text', text: 'has successfully completed the {course} programme, including practical driving lessons and the theory (CBT) examination.', x: 50, y: 55, w: 62, size: 12, font: 'helvetica', color: '#111827', align: 'center' },
    { type: 'text', text: 'Certificate No: {certificate_no}\nDate issued: {date}\nStudent ID: {student_code}', x: 8.5, y: 77, w: 40, size: 10, font: 'helvetica', color: '#6B7280', align: 'left' },
    { type: 'signature', x: 77, y: 72, w: 20 },
    { type: 'line', x: 77, y: 82.5, w: 26, color: '#111827' },
    { type: 'text', text: '{signatory}', x: 77, y: 83.5, w: 30, size: 10, font: 'helvetica-bold', color: '#111827', align: 'center' },
    { type: 'text', text: 'Authorised signature', x: 77, y: 86, w: 30, size: 9, font: 'helvetica', color: '#6B7280', align: 'center' },
    { type: 'qr', x: 50, y: 74, size: 10 },
    { type: 'text', text: 'Scan to verify', x: 50, y: 91.3, w: 20, size: 7, font: 'helvetica', color: '#6B7280', align: 'center' },
  ],
};

const hex = (v, d = '#111827') => (/^#[0-9a-fA-F]{6}$/.test(String(v || '')) ? v : d);
const clampN = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };

/** Validate & normalise a layout coming from the editor (never trust the client). */
function cleanLayout(l) {
  if (!l || typeof l !== 'object') throw Object.assign(new Error('Invalid layout'), { status: 400 });
  const orientation = l.orientation === 'portrait' ? 'portrait' : 'landscape';
  const frame = l.frame === 'none' ? 'none' : 'classic';
  const els = Array.isArray(l.elements) ? l.elements.slice(0, 40) : [];
  const elements = els.map((e) => {
    const base = { x: clampN(e.x, -10, 110, 50), y: clampN(e.y, -10, 110, 50) };
    switch (e.type) {
      case 'text': return {
        type: 'text', ...base, text: String(e.text ?? '').slice(0, 600), w: clampN(e.w, 2, 120, 60), size: clampN(e.size, 4, 120, 14),
        font: FONTS[e.font] ? e.font : 'helvetica', color: hex(e.color), align: ['left', 'center', 'right'].includes(e.align) ? e.align : 'center',
        spacing: clampN(e.spacing, 0, 20, 0), upper: !!e.upper, ...(e.key === 'name' ? { key: 'name' } : {}),
      };
      case 'line': return { type: 'line', ...base, w: clampN(e.w, 1, 120, 40), color: hex(e.color, '#9CA3AF'), thick: clampN(e.thick, 0.2, 6, 0.8) };
      case 'qr': return { type: 'qr', ...base, size: clampN(e.size, 4, 30, 10), color: hex(e.color, '#111827') };
      case 'signature': return { type: 'signature', ...base, w: clampN(e.w, 4, 60, 20) };
      case 'logo': return { type: 'logo', ...base, w: clampN(e.w, 3, 60, 10) };
      default: return null;
    }
  }).filter(Boolean);
  return { orientation, frame, elements };
}

function fill(text, data) {
  return String(text).replace(/\{(\w+)\}/g, (m, k) => (PLACEHOLDERS.includes(k) ? String(data[k] ?? '') : m));
}

async function activeTemplate(client = db) {
  return client.one('SELECT * FROM certificate_templates WHERE active ORDER BY id DESC LIMIT 1');
}
async function uploadData(idv) {
  if (!idv) return null;
  const u = await db.one('SELECT data, mime FROM uploads WHERE id = $1', [idv]);
  return u && u.mime.startsWith('image/') && u.mime !== 'image/webp' ? u.data : null; // pdfkit embeds JPEG/PNG
}

function publicBase(req) {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/$/, '');
  return `${req.protocol}://${req.get('host')}`;
}

/**
 * Render a certificate PDF to `res`.
 * data: { name, course, date, completed, certificate_no, student_code, signatory, verify_url }
 */
async function render(res, { template, data, school, filename, watermark }) {
  const layout = template?.layout ? cleanLayout(template.layout) : DEFAULT_LAYOUT;
  const [W, H] = PAGE[layout.orientation];
  const doc = new pk.PDFDocument({ size: 'A4', layout: layout.orientation, margin: 0, info: { Title: `Certificate ${data.certificate_no}`, Author: school.name } });
  for (const [k, f] of Object.entries(FONTS)) if (f.file) doc.registerFont(k, path.join(FONT_DIR, f.file));
  const font = (k) => (FONTS[k]?.file ? k : FONTS[k]?.pdf || 'Helvetica');

  const [bg, sig] = await Promise.all([uploadData(template?.background_upload_id), uploadData(template?.signature_upload_id)]);
  const qr = data.verify_url ? await QRCode.toBuffer(data.verify_url, { margin: 0, errorCorrectionLevel: 'M', width: 320 }) : null;

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${String(filename || 'certificate').replace(/[^\w.-]/g, '_')}.pdf"`);
  doc.pipe(res);

  doc.rect(0, 0, W, H).fill('#FFFFFF');
  if (bg) doc.image(bg, 0, 0, { width: W, height: H });
  else if (layout.frame === 'classic') {
    doc.rect(18, 18, W - 36, H - 36).lineWidth(3).strokeColor('#D6246E').stroke();
    doc.rect(28, 28, W - 56, H - 56).lineWidth(0.8).strokeColor('#111827').stroke();
  }
  const vars = { ...data, school: school.name };
  for (const e of layout.elements) {
    const x = (e.x / 100) * W, y = (e.y / 100) * H;
    if (e.type === 'text') {
      const w = (e.w / 100) * W;
      const left = e.align === 'center' ? x - w / 2 : e.align === 'right' ? x - w : x;
      let t = fill(e.text, vars);
      if (e.upper) t = t.toUpperCase();
      doc.font(font(e.font)).fontSize(e.size).fillColor(e.color);
      // Long names shrink to fit on one line instead of wrapping.
      if (e.key === 'name') { let s = e.size; while (s > 10 && doc.fontSize(s).widthOfString(t, { characterSpacing: e.spacing }) > w) s -= 1; }
      doc.text(t, left, y, { width: w, align: e.align, characterSpacing: e.spacing, lineGap: 2 });
    } else if (e.type === 'line') {
      const w = (e.w / 100) * W;
      doc.moveTo(x - w / 2, y).lineTo(x + w / 2, y).lineWidth(e.thick || 0.8).strokeColor(e.color).stroke();
    } else if (e.type === 'qr' && qr) {
      const s = (e.size / 100) * W;
      doc.image(qr, x - s / 2, y, { width: s, height: s });
    } else if (e.type === 'signature' && sig) {
      const w = (e.w / 100) * W;
      doc.image(sig, x - w / 2, y, { fit: [w, w * 0.45], align: 'center', valign: 'bottom' });
    } else if (e.type === 'logo' && fs.existsSync(LOGO)) {
      const w = (e.w / 100) * W;
      doc.image(LOGO, x - w / 2, y, { width: w });
    }
  }
  if (watermark) {
    doc.save().rotate(-24, { origin: [W / 2, H / 2] }).font('Helvetica-Bold').fontSize(90).fillColor('#D6246E').opacity(0.12)
      .text(watermark, 0, H / 2 - 50, { width: W, align: 'center' }).restore();
  }
  doc.end();
}

/** Data printed on a certificate row (joined with student info). */
function certData(c, req, signatory) {
  const fmt = (d) => (d ? new Date(String(d).length === 10 ? d + 'T12:00:00' : d).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Lagos' }) : '');
  return {
    name: c.name_on_certificate, course: c.course_name || 'driver training', certificate_no: c.certificate_no, student_code: c.student_code,
    date: fmt(c.approved_at || c.created_at), completed: fmt(c.completed_on || c.created_at), signatory: c.approved_by_name || signatory || 'Director',
    verify_url: c.verify_code ? `${publicBase(req)}/verify/${c.verify_code}` : null,
  };
}

const newVerifyCode = () => crypto.randomBytes(8).toString('base64url').replace(/[-_]/g, 'x').slice(0, 10).toUpperCase();

/**
 * Issue a certificate automatically if the student is eligible and has none yet.
 * Safe to call any time (idempotent); never throws — failures are logged.
 */
async function autoIssue(studentId) {
  try {
    const [s] = await studentSummaries('u.id = $1', [studentId]);
    if (!s || s.certificate_status || !eligibility(s).eligible) return null;
    const settings = await getSettings();
    const auto = !!settings.policy?.certificate_auto_approve;
    const made = await db.tx(async (c) => {
      const tpl = await activeTemplate(c);
      const n = (await c.one(`SELECT nextval('certificate_no_seq') AS n`)).n;
      const no = `MDS/CERT/${new Date().getFullYear()}/${String(n).padStart(4, '0')}`;
      const r = await c.one(
        `INSERT INTO certificates (student_id, certificate_no, name_on_certificate, status, approved_at, template_id, course_name, completed_on, auto_generated, verify_code)
         VALUES ($1,$2,$3,$4,$5,$6,$7,(now() AT TIME ZONE $9)::date,true,$8)
         ON CONFLICT (student_id) DO NOTHING RETURNING *`,
        [s.id, no, s.certificate_name || s.full_name, auto ? 'approved' : 'pending', auto ? new Date() : null, tpl?.id || null, s.course_name, newVerifyCode(), db.TZ]);
      if (!r) return null;
      if (auto) await c.query(`UPDATE student_profiles SET training_status='certified' WHERE user_id=$1`, [s.id]);
      await audit.log(null, 'certificate.auto_generated', 'certificate', r.id, { student_id: s.id, certificate_no: no, auto_approved: auto }, c);
      if (auto) {
        await notify({ user: s.id }, { title: 'Your certificate is ready', body: `Congratulations! Certificate ${no} has been issued. Download your copy from your dashboard.`, kind: 'info', link: '#/' }, c);
        await notify({ roles: ['ceo', 'admin'] }, { title: 'Certificate issued', body: `${s.full_name} completed training and was issued ${no}.`, kind: 'info', link: '#/certificates' }, c);
      } else {
        await notify({ user: s.id }, { title: 'Training complete', body: 'Your certificate has been generated and is awaiting final approval by the school.', kind: 'info', link: '#/' }, c);
        await notify({ role: 'ceo' }, { title: 'Certificate awaiting approval', body: `${s.full_name} has met every requirement. Their certificate ${no} is ready for your approval.`, kind: 'alert', link: '#/certificates' }, c);
      }
      return r;
    });
    return made;
  } catch (e) {
    console.error('[certs] auto-issue failed', e.message);
    return null;
  }
}

module.exports = { FONTS, PLACEHOLDERS, DEFAULT_LAYOUT, cleanLayout, render, certData, activeTemplate, autoIssue, newVerifyCode, publicBase };
