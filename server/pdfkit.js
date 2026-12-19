// pdfkit loads fontkit, which is an ES module. Requiring it from CommonJS works on Node 22+, but not on every
// serverless runtime (Vercel's loader refuses it). Loading pdfkit's own ES-module build with import() works everywhere.
let PDFDocument = null;
const ready = import('pdfkit').then((m) => { PDFDocument = m.default; });
ready.catch((e) => console.error('[pdfkit] failed to load', e));
module.exports = { ready, get PDFDocument() { return PDFDocument; } };
