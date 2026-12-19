'use strict';
// Turns the text of a question-paper PDF into CBT questions.
// Understands: numbered questions ("12." / "12)" / "12 "), lettered options ("A." / "A)"),
// a correct answer marked with ✓ / "(correct)" / "Answer: B", an "Answer key" section of
// "12 B" pairs, optional "Explanation:" lines and topic headings like "Road signs   12 questions".

const QRE = /^(\d{1,3})\s*[.)]?\s+(["'“‘(]?[A-Za-z].*)$/;
const ORE = /^\(?([A-Fa-f])[.)]\s*(.*)$/;
const ANS = /^(?:correct\s+answer|answer|ans)\s*[:.\-–]?\s*\(?([A-F])\)?(?:[.)\s]|$)/i;
const EXP = /^(?:explanation|reason)\s*[:.\-–]\s*(.*)$/i;
const KEY_HEAD = /^(?:answer\s*key|answers|answer\s*sheet|solutions?)\b.{0,25}$/i;
const CAT = /^([A-Za-z][A-Za-z &/,'-]{2,40}?)\s+\d{1,3}\s+questions?$/i;
const TICK = /\s*(?:✓|✔|☑|\(correct\)|\[correct\]|\*)\s*$/i;

const norm = (s) => s.replace(/\d+/g, '#').replace(/\s+/g, ' ').trim().toLowerCase();

async function pdfPages(buf) {
  const { extractText, getDocumentProxy } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(buf));
  const { text } = await extractText(pdf, { mergePages: false });
  return Array.isArray(text) ? text : [text];
}

function parsePages(pages, { category = 'General' } = {}) {
  const lines = pages.map((p) => String(p || '').split(/\r?\n/).map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean));
  // Headers/footers: the same line (digits ignored) on many pages.
  const seen = new Map();
  for (const ls of lines) for (const k of new Set(ls.map(norm))) seen.set(k, (seen.get(k) || 0) + 1);
  const noiseMin = Math.max(3, Math.ceil(pages.length * 0.3));
  const noise = (l) => pages.length >= 3 && seen.get(norm(l)) >= noiseMin;

  const found = []; const key = {};
  let q = null, target = null, cat = category, inKey = false;
  const finish = () => {
    if (q) { // options must run A, B, C… with no gaps
      q.options = []; for (const k of 'ABCDEF') { if (q.opts[k] == null) break; q.options.push(q.opts[k]); }
      found.push(q);
    }
    q = null; target = null;
  };

  for (const ls of lines) {
    target = null; // text at the top of a new page never continues the last field
    for (const l of ls) {
      if (/^page \d+( of \d+)?$/i.test(l) || /^\d+\s*\/\s*\d+$/.test(l)) continue;
      if (KEY_HEAD.test(l) && !ORE.test(l)) { finish(); inKey = true; }
      if (inKey && QRE.test(l) && !/^\d+\s+[A-F]$/.test(l) && !/^(\d{1,3}\s*[.):\-–]?\s*[A-F]\b\s*)+$/.test(l)) inKey = false;
      if (inKey) {
        for (const m of l.matchAll(/(?:^|\s)(\d{1,3})\s*[.):\-–]?\s*([A-F])(?=\s|$|[.,;])/g)) key[+m[1]] = m[2];
        continue;
      }
      let m;
      if ((m = l.match(CAT)) && !ORE.test(l)) { finish(); cat = m[1].trim(); continue; }
      if ((m = l.match(QRE)) && !/^\d+\s+[A-F]$/.test(l)) {
        finish();
        q = { n: +m[1], category: cat, question: m[2], opts: {}, answer: null, explanation: '' };
        target = 'q'; continue;
      }
      if (!q) continue;
      if ((m = l.match(ANS))) { q.answer = m[1].toUpperCase(); target = null; continue; }
      if ((m = l.match(EXP))) { q.explanation = m[1]; target = 'e'; continue; }
      if ((m = l.match(ORE))) {
        // two-column layouts put two options on one line: "A. Stop   C. Yield"
        const parts = l.split(/\s+(?=\(?[B-F][.)]\s)/); let took = false;
        for (const part of parts) {
          const pm = part.match(ORE); if (!pm) continue;
          const letter = pm[1].toUpperCase();
          if (q.opts[letter] != null) continue;
          let t = pm[2];
          if (TICK.test(t)) { t = t.replace(TICK, ''); q.answer = letter; }
          q.opts[letter] = t; target = letter; took = true;
        }
        if (took) continue;
      }
      if (noise(l) || !target) continue;
      if (target === 'q') q.question += ' ' + l;
      else if (target === 'e') q.explanation += ' ' + l;
      else {
        let t = l;
        if (TICK.test(t)) { t = t.replace(TICK, ''); q.answer = target; }
        q.opts[target] += ' ' + t;
      }
    }
  }
  finish();

  // Same number seen twice (e.g. a numbered list earlier in a handbook): keep the real question.
  const byN = new Map();
  for (const x of found) {
    if (x.options.length < 2) continue;
    byN.set(x.n, x);
  }
  const items = []; const skipped = [];
  for (const x of byN.values()) {
    const letter = x.answer || key[x.n];
    const idx = letter ? 'ABCDEF'.indexOf(letter) : -1;
    const clean = (s) => s.replace(/\s+/g, ' ').trim();
    if (idx < 0 || idx >= x.options.length) { skipped.push({ n: x.n, question: clean(x.question), reason: 'no answer found' }); continue; }
    items.push({ n: x.n, category: clean(x.category).slice(0, 60), question: clean(x.question), options: x.options.map(clean), answer_index: idx, explanation: clean(x.explanation) || null });
  }
  items.sort((a, b) => a.n - b.n);
  return { items, skipped, keyCount: Object.keys(key).length };
}

module.exports = { pdfPages, parsePages };
