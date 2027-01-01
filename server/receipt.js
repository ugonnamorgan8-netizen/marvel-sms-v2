// Reads the amount paid from a receipt screenshot (bank app receipt, transfer screenshot, debit alert).
// OCR runs on the server with Tesseract (free, no outside AI service). The result is only a check:
// staff still confirm every payment, and the confirm screen shows what the receipt says.
'use strict';

// A money value: optional currency mark (₦, N, NGN, #, =N=; OCR often turns ₦ into N, H, W or #),
// then digits with thousands commas and/or kobo. Bare digit runs (account numbers, session IDs) don't count.
const MONEY = /(?:(₦|NGN|=N=|N|#|H|W|£|¥)\s?)?(\d{1,3}(?:[,.\s]\d{3})+(?:[.,]\d{2})?|\d+[.,]\d{2})(?!\d)/gi;
const GOOD = /\b(amount|amt|total|paid|sent|transfer(?:red)?|debit(?:ed)?|you sent|value)\b/i;
const BAD = /\b(fee|fees|charge|charges|commission|vat|stamp|bal|balance|avail|available|ledger|session|acct|account|a\/c|ref|reference|id|phone|date|time|nuban)\b/i;

function toNumber(raw) {
  let s = raw.replace(/\s/g, '');
  // "40.000,00" (European) is rare in Nigeria; treat the last separator followed by exactly 2 digits as kobo.
  const m = s.match(/^(.*?)[.,](\d{2})$/);
  let whole = m ? m[1] : s;
  const kobo = m ? m[2] : '00';
  whole = whole.replace(/[.,]/g, '');
  const n = Number(`${whole}.${kobo}`);
  return Number.isFinite(n) ? n : null;
}

/**
 * Picks the amount paid from OCR text. Returns { amount, how } or null.
 * how: 'labelled' (next to a word such as "Amount"), 'headline' (a stand-alone ₦ figure)
 * or 'only' (the single money value on the receipt that isn't a fee or balance).
 */
function pickAmount(text) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const letters = (t) => t.replace(/[^a-z]/gi, '');
  const found = [];
  lines.forEach((line, i) => {
    for (const m of line.matchAll(MONEY)) {
      const amount = toNumber(m[2]);
      if (!amount || amount < 100 || amount > 50_000_000) continue;
      const hasMark = !!m[1] || /[.,]\d{2}$/.test(m[2]);
      const before = line.slice(0, m.index), after = line.slice(m.index + m[0].length);
      const prev = lines[i - 1] || '', next = lines[i + 1] || '';
      const prevIsLabel = !letters(before) && prev.length <= 30 && !MONEY.test(prev); MONEY.lastIndex = 0;
      const nextIsLabel = next.length <= 20 && !/\d/.test(next);
      if (BAD.test(before) || BAD.test(after) || (prevIsLabel && BAD.test(prev))) continue;
      const good = GOOD.test(before) || GOOD.test(after) || (prevIsLabel && GOOD.test(prev)) || (nextIsLabel && GOOD.test(next));
      const alone = !letters(before) && letters(after).length <= 3;
      found.push({ amount, good, alone, hasMark });
    }
  });
  const marked = found.filter((f) => f.hasMark);
  const labelled = marked.find((f) => f.good);
  if (labelled) return { amount: labelled.amount, how: 'labelled' };
  const headline = marked.find((f) => f.alone);
  if (headline) return { amount: headline.amount, how: 'headline' };
  if (marked.length && marked.every((f) => f.amount === marked[0].amount)) return { amount: marked[0].amount, how: 'only' };
  return null;
}

/** Width x height written in the picture's header (0 when unknown). A tiny file can claim a gigantic picture and exhaust the server's memory. */
function pixels(b) {
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return b.readUInt32BE(16) * b.readUInt32BE(20);
  if (b.length > 30 && b.toString('latin1', 8, 12) === 'WEBP') {
    const t = b.toString('latin1', 12, 16);
    if (t === 'VP8X') return (b.readUIntLE(24, 3) + 1) * (b.readUIntLE(27, 3) + 1);
    if (t === 'VP8L') { const v = b.readUInt32LE(21); return ((v & 0x3fff) + 1) * (((v >>> 14) & 0x3fff) + 1); }
    return (b.readUInt16LE(26) & 0x3fff) * (b.readUInt16LE(28) & 0x3fff);
  }
  let most = 0; // JPEG: the largest size any frame header declares
  for (let i = 2; i + 9 < b.length && b[i] === 0xff;) {
    const m = b[i + 1];
    if (m === 0xff) { i++; continue; }
    if (m === 0xda) break;
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) most = Math.max(most, b.readUInt16BE(i + 5) * b.readUInt16BE(i + 7));
    i += 2 + b.readUInt16BE(i + 2);
  }
  return most;
}
const MAX_PIXELS = 50_000_000; // more than any phone screenshot; bigger ones are left for staff to read

let workerP = null;
async function worker() {
  if (!workerP) {
    workerP = (async () => {
      const { createWorker } = require('tesseract.js');
      const os = require('os');
      // Language data is downloaded once per server instance and cached in the temp folder.
      return createWorker('eng', 1, { cachePath: os.tmpdir(), logger: () => {}, errorHandler: () => {} });
    })().catch((e) => { workerP = null; throw e; });
  }
  return workerP;
}

/** OCR an image buffer and return { amount, how } or null. Never throws. */
async function readAmount(buf, mime) {
  if (!buf || !/^image\/(jpeg|png|webp)$/.test(mime || '')) return null;
  const px = pixels(buf);
  if (!px || px > MAX_PIXELS) return null;
  try {
    const w = await worker();
    const { data } = await w.recognize(buf);
    return pickAmount(data.text);
  } catch (e) {
    console.error('[receipt] OCR failed', e.message);
    return null;
  }
}

module.exports = { readAmount, pickAmount, pixels, MAX_PIXELS };
