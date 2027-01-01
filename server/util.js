class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const bad = (msg) => new HttpError(400, msg);
const forbidden = (msg = 'You do not have permission to do that') => new HttpError(403, msg);
const notFound = (what = 'Record') => new HttpError(404, `${what} not found`);

/** Wrap async route handlers so thrown errors reach the error middleware. */
const h = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// ── tiny validators ──
function str(v, name, { required = false, max = 500, min = 0 } = {}) {
  if (v === undefined || v === null || v === '') {
    if (required) throw bad(`${name} is required`);
    return null;
  }
  const s = String(v).trim();
  if (required && !s) throw bad(`${name} is required`);
  if (s.length > max) throw bad(`${name} is too long (max ${max})`);
  if (s.length < min) throw bad(`${name} must be at least ${min} characters`);
  return s || null;
}
function num(v, name, { required = false, min = -Infinity, max = Infinity, int = false } = {}) {
  if (v === undefined || v === null || v === '') {
    if (required) throw bad(`${name} is required`);
    return null;
  }
  const n = Number(v);
  if (!Number.isFinite(n)) throw bad(`${name} must be a number`);
  if (int && !Number.isInteger(n)) throw bad(`${name} must be a whole number`);
  if (n < min || n > max) throw bad(`${name} must be between ${min} and ${max}`);
  return n;
}
/** Optional phone number: Nigerian (080…, +234…) or any international +number. Kept as typed. */
function phone(v, name = 'Phone', { required = false } = {}) {
  const s = str(v, name, { required, max: 30 });
  if (!s) return s;
  const d = s.replace(/[\s\-().]/g, '');
  if (!/^(\+?234|0)[789][01]\d{8}$/.test(d) && !/^\+[1-9]\d{7,14}$/.test(d)) throw bad(`${name} doesn't look like a phone number. Use a format like 08031234567.`);
  return s;
}
function email(v, name = 'Email', { required = false } = {}) {
  const s = str(v, name, { required, max: 120 });
  if (!s) return s;
  if (!/^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[A-Za-z]{2,}$/.test(s)) throw bad(`${name} doesn't look like an email address`);
  return s;
}
function money(v, name, opts = {}) {
  const n = num(v, name, { min: 0.01, max: 100_000_000, ...opts });
  return n === null ? null : Math.round(n * 100) / 100;
}
function oneOf(v, name, list, { required = false } = {}) {
  if (v === undefined || v === null || v === '') {
    if (required) throw bad(`${name} is required`);
    return null;
  }
  if (!list.includes(v)) throw bad(`${name} must be one of: ${list.join(', ')}`);
  return v;
}
function date(v, name, { required = false } = {}) {
  if (!v) {
    if (required) throw bad(`${name} is required`);
    return null;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(Date.parse(v)) || new Date(v).toISOString().slice(0, 10) !== v) throw bad(`${name} must be a date (YYYY-MM-DD)`);
  return v;
}
function id(v, name = 'id') {
  if (v === undefined || v === null || v === '') throw bad(`${name} is required`);
  const n = Number(v);
  // Database ids are 32-bit; anything bigger can't exist (and would make Postgres throw), so answer "invalid".
  if (!Number.isInteger(n) || n < 1 || n > 2147483647) throw bad(`Invalid ${name}`);
  return n;
}

function ipOf(req) {
  // req.ip honours Express "trust proxy", so a client can't spoof its address with X-Forwarded-For.
  return req.ip || req.socket?.remoteAddress || '';
}

/** One-time password: two words + 4 random chars + 2 digits (~50 bits, CSPRNG), still easy to read out. */
function tempPassword() {
  const c = require('crypto');
  const words = ['Drive', 'Road', 'Gear', 'Lane', 'Wheel', 'Brake', 'Signal', 'Route', 'Clutch', 'Mirror', 'Turn', 'Cruise',
    'Park', 'Steer', 'Horn', 'Light', 'Bridge', 'Track', 'Speed', 'Shift', 'Amber', 'Green', 'Coast', 'Merge'];
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789';
  const pick = () => words[c.randomInt(words.length)];
  const tail = Array.from({ length: 4 }, () => abc[c.randomInt(abc.length)]).join('');
  return `${pick()}-${pick()}-${tail}${c.randomInt(10, 100)}`;
}

module.exports = { HttpError, bad, forbidden, notFound, h, str, num, phone, email, money, oneOf, date, id, ipOf, tempPassword };
