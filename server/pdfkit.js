// pdfkit loads fontkit, which is an ES module. Requiring it from CommonJS works on Node 22+, but not on every
// serverless runtime (Vercel's loader refuses it). Loading pdfkit's own ES-module build with import() works everywhere.
// Loaded on first use only, so requests that never make a PDF don't pay for it on a cold start.
let PDFDocument = null;
let loading = null;
function load() {
  if (!loading) {
    loading = import('pdfkit').then((m) => { PDFDocument = m.default; });
    loading.catch((e) => { loading = null; console.error('[pdfkit] failed to load', e); });
  }
  return loading;
}
/** Requests that produce a PDF (reports, receipts, certificates, design preview). */
const PDF_PATH = /(\.pdf|\/pdf|\/receipt|\/templates\/preview)$/;
module.exports = { load, PDF_PATH, get PDFDocument() { return PDFDocument; } };
