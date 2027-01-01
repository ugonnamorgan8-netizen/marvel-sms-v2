// Core UI toolkit: safe templating, API client, modals, toasts, formatting, icons.
import { ICONS } from './icons.js';
import { S } from './state.js';

// ───── Safe HTML templating (everything interpolated is escaped unless wrapped in raw()) ─────
class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
export const raw = (s) => new Raw(String(s ?? ''));
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
// structuredClone is missing before iOS 15.4 / Chrome 98; API data is plain JSON, so a JSON copy is equivalent there.
export const clone = (v) => (typeof structuredClone === 'function' ? structuredClone(v) : JSON.parse(JSON.stringify(v)));
export const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ESC[c]);
function val(v) {
  if (v === null || v === undefined || v === false) return '';
  if (v instanceof Raw) return v.s;
  if (Array.isArray(v)) return v.map(val).join('');
  return esc(v);
}
export function html(strings, ...vals) {
  let out = strings[0];
  for (let i = 0; i < vals.length; i++) out += val(vals[i]) + strings[i + 1];
  return new Raw(out);
}

// ───── Top progress bar: only while the app itself is opening or reloading, never for later work ─────
const prog = { n: 0, el: null, t: null, off: false, idle: null };
export function progressStart() {
  clearTimeout(prog.idle);
  if (prog.n++ > 0 || prog.off) return;
  clearTimeout(prog.t);
  prog.t = setTimeout(() => {
    prog.el = prog.el || Object.assign(document.createElement('div'), { className: 'topprog', innerHTML: '<i></i>' });
    if (!prog.el.isConnected) document.body.append(prog.el);
    prog.el.classList.remove('done'); prog.el.classList.add('on');
    prog.el.firstChild.style.transform = 'scaleX(.08)';
    requestAnimationFrame(() => { if (prog.n) prog.el.firstChild.style.transform = 'scaleX(.75)'; });
  }, 120);
}
export function progressDone() {
  if (prog.n === 0 || --prog.n > 0 || prog.off) return;
  prog.idle = setTimeout(pageLoaded, 1000); // pages outside the app (certificate check, enrolment form)
  finishBar();
}
/** The first page is on screen: the bar stays away until the next reload. */
export function pageLoaded() {
  if (prog.off) return;
  prog.off = true;
  clearTimeout(prog.idle);
  finishBar();
}
function finishBar() {
  clearTimeout(prog.t);
  if (!prog.el?.classList.contains('on')) return;
  prog.el.firstChild.style.transform = 'scaleX(1)';
  prog.el.classList.add('done');
  prog.t = setTimeout(() => { prog.el.classList.remove('on', 'done'); prog.el.firstChild.style.transform = 'scaleX(0)'; }, 350);
}

// ───── Tiny IndexedDB key/value store (offline outbox + local files) ─────
const idb = (() => {
  let dbp;
  const open = () => (dbp = dbp || new Promise((res, rej) => {
    const r = indexedDB.open('marvel', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('outbox', { keyPath: 'id' }); r.result.createObjectStore('files'); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
  const run = async (store, mode, fn) => { const db = await open(); return new Promise((res, rej) => { const tx = db.transaction(store, mode); const q = fn(tx.objectStore(store)); tx.oncomplete = () => res(q?.result); tx.onerror = () => rej(tx.error); }); };
  return {
    put: (store, v, k) => run(store, 'readwrite', (s) => s.put(v, k)),
    get: (store, k) => run(store, 'readonly', (s) => s.get(k)),
    del: (store, k) => run(store, 'readwrite', (s) => s.delete(k)),
    all: (store) => run(store, 'readonly', (s) => s.getAll()),
  };
})();

// ───── API ─────
// • GETs: short in-memory cache (instant back-navigation), timeout + one retry for flaky 2G links.
// • Writes: idempotency key so a retried/replayed request can never be applied twice;
//   when the network is down, whitelisted writes are queued in IndexedDB and replayed automatically.
export class ApiError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const memo = new Map();
const TTL = 30_000;
export const invalidate = () => memo.clear();
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const QUEUEABLE = [
  /^\/sessions$/, /^\/sessions\/\d+\/(complete|confirm|cancel)$/, /^\/payments(\/submit)?$/, /^\/expenses$/,
  /^\/students$/, /^\/students\/\d+$/, /^\/charges$/, /^\/cbt\/attempts\/\d+\/answer$/, /^\/notifications(\/read)?$/,
  /^\/auth\/profile$/, /^\/auth\/avatar$/, /^\/daily-reports$/, /^\/reviews$/,
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function send(path, { method, body, headers = {}, timeout }) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    return await fetch('/api' + path, {
      method, credentials: 'same-origin', signal: ctl.signal,
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'marvel',
        // Tells the server whether a person is really using the app, so background checks don't keep an idle session alive.
        'X-Active': Date.now() - S.lastActive < 120_000 ? '1' : '0', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } finally { clearTimeout(timer); }
}

export async function api(path, { method = 'GET', body, quiet = false, fresh = false, noQueue = false, headers = {} } = {}) {
  const isGet = method === 'GET';
  if (isGet && !fresh) {
    const hit = memo.get(path);
    if (hit && Date.now() - hit.t < TTL) return clone(hit.data);
  }
  if (!isGet) headers = { 'Idempotency-Key': uid(), ...headers };
  let res;
  progressStart();
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        res = await send(path, { method, body, headers, timeout: isGet ? 25_000 : 60_000 });
        break;
      } catch (e) {
        const offline = !navigator.onLine;
        if (isGet && attempt === 0 && !offline) { await sleep(1200); continue; }
        if (!isGet && !noQueue && QUEUEABLE.some((r) => r.test(path.split('?')[0]))) {
          await outbox.add({ path, method, body, headers });
          return { queued: true };
        }
        throw new ApiError(0, offline ? 'You are offline' : e.name === 'AbortError' ? 'The network is too slow — please try again' : 'Cannot reach the server');
      }
    }
  } finally { progressDone(); }
  const data = res.headers.get('content-type')?.includes('json') ? await res.json().catch(() => ({})) : {};
  if (!res.ok) {
    // Offline fallback from the service worker for a write → queue it.
    if (res.status === 504 && !isGet && !noQueue && QUEUEABLE.some((r) => r.test(path.split('?')[0]))) {
      await outbox.add({ path, method, body, headers });
      return { queued: true };
    }
    const err = new ApiError(res.status, data.error || `Request failed (${res.status})`);
    if (Array.isArray(data.details)) err.details = data.details;
    if (res.status === 401 && !quiet) window.dispatchEvent(new CustomEvent('auth:lost'));
    if (res.status === 428) window.dispatchEvent(new CustomEvent('auth:must-change'));
    if (res.status === 503) window.dispatchEvent(new CustomEvent('app:maintenance', { detail: err.message }));
    throw err;
  }
  if (isGet) memo.set(path, { t: Date.now(), data: clone(data) });
  else invalidate();
  return data;
}
export const get = (p, o = {}) => api(p, o);
export const post = (p, body = {}, o = {}) => api(p, { method: 'POST', body, ...o });
export const put = (p, body = {}, o = {}) => api(p, { method: 'PUT', body, ...o });

// ───── Offline outbox ─────
export const outbox = {
  syncing: false,
  async add(entry) {
    await idb.put('outbox', { id: uid(), at: new Date().toISOString(), user: S.me?.id, ...entry });
    toast('Saved on this device — it will sync automatically when you are back online', 'ok');
    this.changed();
  },
  async list() { try { return (await idb.all('outbox')).sort((a, b) => a.at.localeCompare(b.at)); } catch { return []; } },
  async count() { return (await this.list()).length; },
  changed() { window.dispatchEvent(new CustomEvent('outbox:change')); },
  /** Replay queued writes in order. Files saved offline ("local:<key>") are uploaded first. */
  async flush() {
    if (this.syncing || !navigator.onLine || !S.me) return;
    this.syncing = true;
    let done = 0, failed = 0;
    try {
      for (const e of await this.list()) {
        if (e.user && e.user !== S.me?.id) continue; // saved by someone else on this phone: wait for them
        try {
          const body = e.body ? { ...e.body } : e.body;
          for (const [k, v] of Object.entries(body || {})) {
            if (typeof v === 'string' && v.startsWith('local:')) {
              const data = await idb.get('files', v.slice(6));
              if (!data) { body[k] = null; continue; }
              body[k] = (await api('/uploads', { method: 'POST', body: { data }, noQueue: true, headers: { 'Idempotency-Key': 'up-' + v.slice(6) } })).id;
            }
          }
          const r = await api(e.path, { method: e.method, body, noQueue: true, headers: { ...e.headers, 'X-Offline-Queued-At': e.at } });
          await idb.del('outbox', e.id);
          for (const v of Object.values(e.body || {})) if (typeof v === 'string' && v.startsWith('local:')) await idb.del('files', v.slice(6));
          done++;
          window.dispatchEvent(new CustomEvent('outbox:synced', { detail: { entry: e, result: r } }));
        } catch (err) {
          if (err.status === 0 || err.status === 401) break; // still offline or signed out: keep it and try later
          // Rejected by the server (validation, permissions, deadline): drop it but tell the user.
          await idb.del('outbox', e.id);
          failed++;
          toast(`An offline change could not be saved: ${err.message}`, 'bad');
        }
      }
    } finally {
      this.syncing = false;
      this.changed();
      if (done) toast(`${done} offline change${done > 1 ? 's' : ''} synced`, 'ok');
      if (done || failed) window.dispatchEvent(new CustomEvent('outbox:flushed'));
    }
  },
  async saveFile(dataUrl) { const k = uid(); await idb.put('files', dataUrl, k); return 'local:' + k; },
};
export const qs = (o) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== '') p.set(k, v);
  const s = p.toString();
  return s ? '?' + s : '';
};

// ───── Formatting ─────
const TZ = 'Africa/Lagos';
export const naira = (n, dp = 0) => '₦' + Number(n || 0).toLocaleString('en-NG', { minimumFractionDigits: dp, maximumFractionDigits: 2 });
export const num = (n) => Number(n || 0).toLocaleString('en-NG');
export const dateF = (d) => (d ? new Date(d.length === 10 ? d + 'T12:00:00' : d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: TZ }) : '—');
export const dateShort = (d) => (d ? new Date(d.length === 10 ? d + 'T12:00:00' : d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: TZ }) : '—');
export const timeF = (d) => (d ? new Date(d).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: TZ }) : '—');
export const dateTime = (d) => (d ? `${dateShort(d)}, ${timeF(d)}` : '—');
export const weekday = (d) => new Date(d).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: TZ });
export function ago(d) {
  if (!d) return 'never';
  const s = (Date.now() - new Date(d)) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d ago`;
  return dateShort(d);
}
export const todayISO = () => new Date().toLocaleDateString('en-CA', { timeZone: TZ });
export const initials = (n) => String(n || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
/** Preset avatars: official Lucide glyphs on brand-friendly colours. */
export const AVATAR_ICONS = ['car', 'steering', 'route', 'gauge', 'rocket', 'zap', 'flame', 'leaf', 'mountain', 'compass', 'anchor', 'crown', 'heart', 'music', 'coffee', 'cat', 'dog', 'bird', 'bike', 'sprout', 'feather', 'ghost', 'trophy', 'smile'];
export const AVATAR_COLORS = ['#e0157a', '#7c3aed', '#2563eb', '#0891b2', '#059669', '#65a30d', '#d97706', '#dc2626', '#db2777', '#475569'];
/** Render a user's avatar: their photo, a chosen preset, or initials. */
export function avatar(u, cls = '') {
  const a = u?.avatar || '';
  const label = esc(u?.full_name || '');
  if (a.startsWith('up:')) return raw(`<span class="avatar ${cls}"><img src="/api/uploads/${encodeURIComponent(a.slice(3))}" alt="" loading="lazy" decoding="async"></span>`);
  const m = /^preset:([a-z]+):(#[0-9a-f]{6})$/.exec(a);
  if (m && ICONS[m[1]]) return raw(`<span class="avatar preset ${cls}" style="background:${m[2]}"><svg class="i" viewBox="0 0 24 24" aria-hidden="true">${ICONS[m[1]]}</svg></span>`);
  return raw(`<span class="avatar ${cls}" title="${label}">${esc(initials(u?.full_name))}</span>`);
}
export const cap = (s) => String(s || '').replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

const STATUS_TONE = {
  confirmed: 'ok', completed: 'ok', approved: 'ok', active: 'ok', passed: 'ok', collected: 'ok', certified: 'ok', in_training: 'info',
  pending: 'warn', scheduled: 'info', enrolled: 'info', printed: 'info', pending_approval: 'warn',
  rejected: 'bad', voided: 'bad', missed: 'bad', cancelled: '', suspended: 'bad', withdrawn: '', void: '', failed: 'bad', maintenance: 'warn', retired: '',
};
export const badge = (status, label) => html`<span class="badge ${STATUS_TONE[status] ?? ''}">${label || cap(status)}</span>`;
export const FLAG_LABEL = {
  cash: 'Cash', no_proof: 'No receipt', large: 'Large amount', backdated: 'Back-dated', future_date: 'Future date',
  duplicate_reference: 'Duplicate ref', duplicate_proof: 'Same receipt reused', overpayment: 'Over balance', after_hours: 'After hours', not_on_statement: 'Not on statement',
  amount_from_receipt: 'Amount read from receipt', receipt_unread: "Receipt couldn't be read", corrected: 'Corrected amount',
};
export const flags = (list = []) => list.map((f) => html`<span class="badge ${['duplicate_proof', 'duplicate_reference', 'not_on_statement'].includes(f) ? 'bad' : 'warn'}">${FLAG_LABEL[f] || f}</span>`);

// ───── Icons: official Lucide set (see icons.js) ─────
export const icon = (name, cls = '') => raw(`<svg class="i ${cls}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ICONS.info}</svg>`);

// Star ratings drawn with the Lucide star glyph (filled = earned).
export const stars = (n, max = 5) => raw(`<span class="stars" role="img" aria-label="${Number(n)} out of ${max}">${Array.from({ length: max }, (_, i) => `<svg class="i sm${i < n ? ' on' : ''}" viewBox="0 0 24 24" aria-hidden="true">${ICONS.star}</svg>`).join('')}</span>`);
// Accessible star picker (radio group). labels: index 1..5 → caption.
export function ratingField(label, name, { value = 5, labels = [] } = {}) {
  const opts = [5, 4, 3, 2, 1].map((v) => `<input type="radio" id="${name}-${v}" name="${name}" value="${v}"${v === Number(value) ? ' checked' : ''}><label for="${name}-${v}" title="${esc(labels[v] || v + ' stars')}"><svg class="i" viewBox="0 0 24 24" aria-hidden="true">${ICONS.star}</svg><span class="sr">${esc(labels[v] || v + ' stars')}</span></label>`).join('');
  return raw(`<fieldset class="field rate-field"><legend>${esc(label)}</legend><div class="rate">${opts}</div><span class="rate-cap small muted" data-caps='${esc(JSON.stringify(labels))}'>${esc(labels[value] || '')}</span></fieldset>`);
}
document.addEventListener('change', (e) => {
  const inp = e.target.closest?.('.rate input'); if (!inp) return;
  const cap = inp.closest('.rate-field').querySelector('.rate-cap');
  try { cap.textContent = JSON.parse(cap.dataset.caps)[inp.value] || ''; } catch {}
});

// ───── Toasts ─────
export function toast(msg, tone = '') {
  let box = document.querySelector('.toasts');
  if (!box) { box = document.createElement('div'); box.className = 'toasts'; box.setAttribute('role', 'status'); box.setAttribute('aria-live', 'polite'); document.body.append(box); }
  while (box.children.length > 2) box.firstChild.remove();
  const t = document.createElement('div');
  t.className = `toast ${tone}`;
  t.innerHTML = String(html`${icon(tone === 'bad' ? 'alert' : tone === 'ok' ? 'check2' : 'info')}<span class="grow">${msg}</span><button class="toast-x" aria-label="Dismiss">${icon('x', 'sm')}</button>`);
  const bye = () => { t.style.transition = 'opacity .25s, transform .25s'; t.style.opacity = '0'; t.style.transform = 'translateY(-6px)'; setTimeout(() => t.remove(), 250); };
  t.querySelector('.toast-x').onclick = bye;
  box.append(t);
  setTimeout(bye, tone === 'bad' ? 7000 : 3600);
}
export const fail = (e) => toast(e?.message || String(e), 'bad');

// ───── Delegated events ─────
/** acts: { name: (el, ev) => {} } wired to [data-act="name"] clicks inside root. */
export function acts(root, map) {
  root.addEventListener('click', (ev) => {
    const t = ev.target.closest('[data-act]');
    if (!t || !root.contains(t)) return;
    const fn = map[t.dataset.act];
    if (fn) { ev.preventDefault(); Promise.resolve(fn(t, ev)).catch(fail); }
  });
}
/** forms: { name: async (data, form) => {} } wired to <form data-form="name"> submit inside root. */
export function forms(root, map) {
  root.addEventListener('submit', async (ev) => {
    const f = ev.target.closest('form[data-form]');
    if (!f || !map[f.dataset.form]) return;
    ev.preventDefault();
    const btn = f.querySelector('[type=submit]') || document.querySelector(`[form="${f.id}"][type=submit]`);
    await busy(btn, () => map[f.dataset.form](formData(f), f));
  });
}
export function formData(f) {
  const out = {};
  for (const el of f.elements) {
    if (!el.name || el.disabled) continue;
    if (el.type === 'checkbox') {
      if (el.dataset.multi !== undefined) { (out[el.name] = out[el.name] || []); if (el.checked) out[el.name].push(el.value); }
      else out[el.name] = el.checked;
    } else if (el.type === 'radio') { if (el.checked) out[el.name] = el.value; }
    else out[el.name] = el.value;
  }
  return out;
}
export async function busy(btn, fn) {
  const label = btn?.innerHTML;
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spin"></span>'; }
  try { return await fn(); }
  catch (e) { fail(e); }
  finally { if (btn && btn.isConnected) { btn.disabled = false; btn.innerHTML = label; } }
}

// ───── Form fields ─────
/**
 * The eye button in password boxes. While a password is visible the browser treats it as ordinary text, so spell-checkers
 * (some send text to a server) and auto-correct are switched off, and it is covered again when the form is sent or the
 * app goes out of view (so it isn't in the phone's recent-apps picture).
 */
export const PW_SAFE = 'spellcheck="false" autocapitalize="off" autocorrect="off" data-gramm="false"';
export const peekBtn = () => html`<button type="button" class="peek" aria-label="Show password" aria-pressed="false">${icon('eye')}</button>`;
function peek(btn, show) {
  const input = btn.parentElement.querySelector('input');
  if (!input) return;
  input.type = show ? 'text' : 'password';
  btn.setAttribute('aria-pressed', String(show));
  btn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
  btn.innerHTML = String(icon(show ? 'eyeoff' : 'eye'));
}
const coverPasswords = (root) => root.querySelectorAll('.peek[aria-pressed="true"]').forEach((b) => peek(b, false));
document.addEventListener('pointerdown', (e) => { if (e.target.closest?.('.peek')) e.preventDefault(); }); // keep the keyboard open
document.addEventListener('click', (e) => { const b = e.target.closest?.('.peek'); if (b) { e.preventDefault(); peek(b, b.getAttribute('aria-pressed') !== 'true'); } });
document.addEventListener('submit', (e) => coverPasswords(e.target), true);
document.addEventListener('visibilitychange', () => { if (document.hidden) coverPasswords(document); });
addEventListener('pagehide', () => coverPasswords(document));

export function field(label, name, o = {}) {
  const { type = 'text', value = '', required, options, hint, placeholder, rows, min, max, step, readonly, attrs = '', full } = o;
  const req = required ? raw(' required') : '';
  const extra = raw(`${min !== undefined ? ` min="${esc(min)}"` : ''}${max !== undefined ? ` max="${esc(max)}"` : ''}${step ? ` step="${esc(step)}"` : ''}${readonly ? ' readonly' : ''} ${attrs}`);
  let control;
  if (type === 'select') {
    control = html`<select class="input" name="${name}"${req}${extra}>${(options || []).map((op) => {
      const [v, l] = Array.isArray(op) ? op : [op, cap(op)];
      return html`<option value="${v}" ${String(v) === String(value ?? '') ? raw('selected') : ''}>${l}</option>`;
    })}</select>`;
  } else if (type === 'textarea') {
    control = html`<textarea class="input" name="${name}" rows="${rows || 3}" placeholder="${placeholder || ''}"${req}${extra}>${value ?? ''}</textarea>`;
  } else if (type === 'checkbox') {
    return html`<label class="check" ${full ? raw('style="grid-column:1/-1"') : ''}><input type="checkbox" name="${name}" ${value ? raw('checked') : ''}${extra}> ${label}</label>`;
  } else if (type === 'password' && !attrs.includes('inputmode="numeric"')) { // PINs stay hidden
    control = html`<div class="pwbox"><input class="input" type="password" name="${name}" placeholder="${placeholder || ''}" ${raw(PW_SAFE)}${req}${extra}>${peekBtn()}</div>`;
  } else {
    control = html`<input class="input" type="${type}" name="${name}" value="${value ?? ''}" placeholder="${placeholder || ''}"${req}${extra}>`;
  }
  return html`<label class="field" ${full ? raw('style="grid-column:1/-1"') : ''}><span>${label}${required ? html` <i>*</i>` : ''}</span>${control}${hint ? html`<small>${hint}</small>` : ''}</label>`;
}

// ───── Modal ─────
/**
 * modal({ title, body, submit: 'Save', tone, wide, onSubmit(data, form, close), acts, onOpen(el) })
 * Resolves with the value passed to close(value) (or null when dismissed).
 */
export function modal({ title, body, submit, tone = 'primary', wide = false, onSubmit, acts: actMap, onOpen, cancel = 'Cancel', foot }) {
  return new Promise((resolve) => {
    const ov = document.createElement('div');
    ov.className = 'overlay';
    const fid = 'm' + Math.random().toString(36).slice(2);
    ov.innerHTML = String(html`<div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-labelledby="${fid}-t">
      <div class="modal-head"><h2 id="${fid}-t">${title}</h2><button class="iconbtn" data-act="__close" aria-label="Close">${icon('x')}</button></div>
      <form id="${fid}" data-form="__m" class="modal-body">${body}</form>
      ${foot !== undefined ? foot : submit ? html`<div class="modal-foot"><button type="button" class="btn" data-act="__close">${cancel}</button><button type="submit" form="${fid}" class="btn ${tone}">${submit}</button></div>` : ''}
    </div>`);
    const opener = document.activeElement;
    const close = (v = null) => {
      document.removeEventListener('keydown', onKey);
      ov.classList.add('closing');
      setTimeout(() => ov.remove(), matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 160);
      if (opener?.isConnected) opener.focus({ preventScroll: true });
      resolve(v);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') return close();
      if (e.key !== 'Tab') return;
      // Keep keyboard focus inside the dialog.
      const f = [...ov.querySelectorAll('button,[href],input:not([type=hidden]),select,textarea,[tabindex]:not([tabindex="-1"])')].filter((x) => !x.disabled && x.offsetParent !== null);
      if (!f.length) return;
      if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
    };
    document.addEventListener('keydown', onKey);
    ov.addEventListener('mousedown', (e) => { if (e.target === ov) close(); });
    acts(ov, { __close: () => close(), ...(actMap ? Object.fromEntries(Object.entries(actMap).map(([k, fn]) => [k, (t, e) => fn(t, e, close, ov)])) : {}) });
    ov.querySelector('form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const f = ev.target;
      if (!f.reportValidity()) return;
      const btn = ov.querySelector(`[form="${fid}"][type=submit]`) || f.querySelector('[type=submit]');
      await busy(btn, async () => { if (onSubmit) await onSubmit(formData(f), f, close); else close(formData(f)); });
    });
    document.body.append(ov);
    onOpen?.(ov);
    setTimeout(() => ov.querySelector('input:not([type=hidden]):not([readonly]),select,textarea')?.focus({ preventScroll: true }), 60);
  });
}
export async function confirmBox(title, text, { ok = 'Confirm', tone = 'primary' } = {}) {
  return (await modal({ title, body: html`<p class="muted">${text}</p>`, submit: ok, tone, onSubmit: (_d, _f, close) => close(true) })) === true;
}
export async function askReason(title, text, { ok = 'Submit', tone = 'danger solid', label = 'Reason', min = 5 } = {}) {
  const r = await modal({
    title, submit: ok, tone,
    body: html`<div class="form">${text ? html`<p class="muted">${text}</p>` : ''}${field(label, 'reason', { type: 'textarea', required: true, attrs: `minlength="${min}"` })}</div>`,
    onSubmit: (d, _f, close) => close(d.reason),
  });
  return r;
}
/** Show a one-time credential (temp password). */
export function showCredentials(title, username, password) {
  return modal({
    title, submit: 'Done',
    body: html`<div class="stack">
      <div class="callout warn">${icon('key')}<div>Share these details privately with the person. The password is shown <b>only once</b> and must be changed at first sign-in.</div></div>
      <div class="card flat"><div class="kv"><div><span>Username</span><b class="mono">${username}</b></div><div><span>Temporary password</span><b class="mono">${password}</b></div></div></div>
      <button type="button" class="btn" data-act="copy">${icon('copy')} Copy details</button></div>`,
    acts: { copy: async () => { await navigator.clipboard?.writeText(`Username: ${username}\nPassword: ${password}\nSign in at: ${location.origin}`); toast('Copied', 'ok'); } },
  });
}

// ───── Files ─────
/** Read a file; images are resized/compressed client-side to keep the database small. */
export async function readFileCompressed(file, maxDim = 1600, quality = 0.8) {
  if (file.type === 'application/pdf') {
    if (file.size > 3 * 1024 * 1024) throw new Error('PDF is larger than 3 MB');
    return await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); });
  }
  if (!file.type.startsWith('image/')) throw new Error('Please choose an image or PDF');
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Could not read image')); i.src = URL.createObjectURL(file); });
  const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  URL.revokeObjectURL(img.src);
  return c.toDataURL('image/jpeg', quality);
}
export async function uploadFile(file, opts) {
  const data = await readFileCompressed(file, opts?.maxDim, opts?.quality);
  try {
    return (await post('/uploads', { data, ...(opts?.purpose ? { purpose: opts.purpose } : {}) }, { noQueue: true })).id;
  } catch (e) {
    if (e.status === 0 || e.status === 504) return outbox.saveFile(data); // offline: keep it on the device
    throw e;
  }
}
/** A file picker field that uploads on change and stores the id in a hidden input. */
export function fileField(label, name, { required, hint } = {}) {
  return html`<div class="field"><span>${label}${required ? html` <i>*</i>` : ''}</span>
    <label class="drop" data-drop="${name}"><input type="file" accept="image/*,application/pdf" hidden data-upload="${name}">
      <span class="drop-label">${icon('upload')}<br>Tap to upload a photo or PDF</span></label>
    <input type="hidden" name="${name}" ${required ? raw('required') : ''}>${hint ? html`<small>${hint}</small>` : ''}</div>`;
}
export function wireUploads(root) {
  root.addEventListener('change', async (e) => {
    const inp = e.target.closest('input[data-upload]');
    if (!inp || !inp.files[0]) return;
    const name = inp.dataset.upload;
    const drop = root.querySelector(`[data-drop="${name}"] .drop-label`);
    const hidden = root.querySelector(`input[type=hidden][name="${name}"]`);
    drop.innerHTML = '<span class="spin dark"></span><br>Uploading…';
    try {
      const file = inp.files[0];
      const id = await uploadFile(file);
      hidden.value = id;
      const local = String(id).startsWith('local:');
      drop.innerHTML = file.type.startsWith('image/')
        ? String(html`<img src="${local ? URL.createObjectURL(file) : `/api/uploads/${id}`}" alt="Uploaded receipt"><br><small>${local ? 'Saved offline — uploads when online. ' : ''}Tap to replace</small>`)
        : String(html`${icon('file')}<br>${file.name}<br><small>Tap to replace</small>`);
    } catch (err) { drop.innerHTML = String(html`${icon('alert')}<br>${err.message}`); hidden.value = ''; }
  });
}

// ───── Small components ─────
export const empty = (title, text = '', ic = 'info') => html`<div class="empty">${icon(ic)}<b>${title}</b>${text ? html`<span class="small">${text}</span>` : ''}</div>`;
/** Skeleton shaped like a typical page (header, stat tiles, list) — shown while a page loads. */
export const pageSkeleton = () => raw(`<div class="skel-page" aria-busy="true" aria-label="Loading"><div class="skel" style="height:34px;width:42%"></div>
  <div class="sk-row">${'<div class="skel" style="height:92px"></div>'.repeat(4)}</div><div class="skel" style="height:64px"></div>
  ${'<div class="skel" style="height:58px"></div>'.repeat(4)}</div>`);
export const skeleton = (n = 3) => html`<div class="stack">${Array.from({ length: n }, () => html`<div class="skel" style="height:72px"></div>`)}</div>`;
export const progressBar = (pct, cls = '') => html`<div class="bar ${cls}"><i style="width:${Math.max(0, Math.min(100, pct || 0))}%"></i></div>`;
export function ring(pct, big, small, { size = 120, stroke = 10, color = '#fff', track = 'rgba(255,255,255,.18)' } = {}) {
  const r = 50 - stroke / 2, c = 2 * Math.PI * r, off = c * (1 - Math.max(0, Math.min(100, pct)) / 100);
  return html`<div class="ring" style="width:${size}px;height:${size}px"><svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="${r}" stroke="${track}" stroke-width="${stroke}" fill="none"/>
    <circle cx="50" cy="50" r="${r}" stroke="${color}" stroke-width="${stroke}" fill="none" stroke-linecap="round" stroke-dasharray="${c}" stroke-dashoffset="${off}"/></svg>
    <div class="c"><div><b>${big}</b><span>${small}</span></div></div></div>`;
}
/**
 * table(cols, rows, { onRow: 'act-name', empty })
 * cols: [{ label, key, render?(row), cls?, primary? }]
 */
export function table(cols, rows, { onRow, emptyMsg = 'Nothing here yet', emptyText = '' } = {}) {
  if (!rows.length) return empty(emptyMsg, emptyText);
  return html`<div class="scroll-x"><table class="tbl resp"><thead><tr>${cols.map((c) => html`<th class="${c.cls || ''}">${c.label}</th>`)}</tr></thead>
    <tbody>${rows.map((r) => html`<tr ${onRow ? raw(`class="click" data-act="${onRow}" data-id="${esc(r.id)}"`) : ''}>${cols.map((c) =>
      html`<td class="${c.cls || ''} ${c.primary ? 'primary' : ''}" data-l="${c.label}">${c.render ? c.render(r) : r[c.key] ?? '—'}</td>`)}</tr>`)}</tbody></table></div>`;
}
/** Open a server-generated PDF/CSV in a new tab (cookies carry auth). */
export const openDoc = (path) => window.open('/api' + path, '_blank', 'noopener');
