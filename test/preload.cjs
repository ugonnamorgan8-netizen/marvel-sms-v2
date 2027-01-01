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
