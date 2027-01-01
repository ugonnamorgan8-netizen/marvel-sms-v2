// Loaded before the server in tests: plain connection to the throwaway database, and NO traffic to anything except this computer.
const pg = require('pg');
const { Pool } = pg;
pg.Pool = class extends Pool { constructor(o) { super({ ...o, ssl: false }); } };
const net = require('net');
const real = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...a) {
  const o = Array.isArray(a[0]) ? a[0][0] : a[0];
  const host = (o && typeof o === 'object' ? o.host : typeof a[1] === 'string' ? a[1] : null) || 'localhost';
  if (!/^(localhost|127\.0\.0\.1|::1)$/.test(host)) { process.nextTick(() => this.destroy(new Error(`blocked in tests: ${host}`))); return this; }
  return real.apply(this, a);
};

// The server has 5 database connections. Code that holds one (inside db.tx) and asks for another can jam the whole server
// when several people do it at once, so every such place is reported in the server's log.
const { AsyncLocalStorage } = require('node:async_hooks'); const nodePath = require('node:path');
const dbFile = nodePath.join(__dirname, '../server/db.js'); const Mod = require('node:module'); const load = Mod._load; const held = new AsyncLocalStorage(); let patched = false;
Mod._load = function (request, parent, isMain) {
  const m = load.apply(this, arguments);
  if (!patched && m && m.tx && m.pool && Mod._resolveFilename(request, parent, isMain) === dbFile) {
    patched = true; const tx = m.tx; const seen = new Set();
    const check = () => { if (!held.getStore()?.open) return; const at = new Error().stack.split('\n').slice(3).filter((l) => /server[\\/]/.test(l) && !/db\.js/.test(l)).slice(0, 2).map((l) => l.replace(/.*server[\\/]/, '').replace(/\)$/, '')).join(' < '); if (!seen.has(at)) { seen.add(at); console.error('SECOND CONNECTION ' + at); } };
    for (const n of ['query', 'one', 'many']) { const f = m[n]; m[n] = function (...a) { check(); return f.apply(this, a); }; }
    m.tx = function (fn) { check(); const s = { open: true }; return held.run(s, () => tx(async (c) => { try { return await fn(c); } finally { s.open = false; } })); };
  }
  return m;
};
