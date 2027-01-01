// Starts a throwaway PostgreSQL + the real server with fake accounts. Never reads .env, never touches Neon.
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import net from 'node:net';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { Pool } = require('pg'); const bcrypt = require('bcryptjs');
const HERE = path.dirname(fileURLToPath(import.meta.url)); const ROOT = path.join(HERE, '..');
const exe = process.platform === 'win32' ? '.exe' : '';
export const PW = 'Fake-pass-1';
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, 'localhost', () => { const p = s.address().port; s.close(() => r(p)); }); });

function pgBin() {
  const c = [process.env.PG_BIN, ...(process.env.PATH || '').split(path.delimiter)];
  for (const base of ['C:/Program Files/PostgreSQL', '/usr/lib/postgresql', '/opt/homebrew/opt']) { try { for (const v of fs.readdirSync(base).sort().reverse()) c.push(path.join(base, v, 'bin')); } catch { /* not there */ } }
  const hit = c.find((d) => d && fs.existsSync(path.join(d, 'initdb' + exe)) && fs.existsSync(path.join(d, 'pg_ctl' + exe)));
  if (!hit) throw new Error('These tests need PostgreSQL installed on this computer (or set PG_BIN to its bin folder).');
  return hit;
}

export async function start() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'marvel-test-')); const data = path.join(dir, 'pg'); const bin = pgBin();
  const pgPort = await freePort();
  execFileSync(path.join(bin, 'initdb' + exe), ['-D', data, '-U', 'postgres', '-A', 'trust', '-E', 'UTF8', '--locale=C', '--no-sync'], { stdio: 'ignore' });
  fs.appendFileSync(path.join(data, 'postgresql.conf'), `\nport=${pgPort}\nlisten_addresses='localhost'\nunix_socket_directories=''\nfsync=off\nsynchronous_commit=off\nfull_page_writes=off\n`);
  const pgProc = spawn(path.join(bin, 'postgres' + exe), ['-D', data], { stdio: 'ignore' });
  const url = (u, d = 'marvel') => `postgresql://${u}@localhost:${pgPort}/${d}`;
  const boot = new Pool({ connectionString: url('postgres', 'postgres'), max: 1 }); boot.on('error', () => {});
  for (let i = 0; ; i++) { try { await boot.query('SELECT 1'); break; } catch (e) { if (i > 100) throw e; await sleep(100); } }
  for (const q of ['CREATE ROLE marvel_owner LOGIN CREATEROLE', 'CREATE ROLE marvel_app LOGIN', 'CREATE DATABASE marvel OWNER marvel_owner']) await boot.query(q);
  await boot.end();
  const db = new Pool({ connectionString: url('postgres'), max: 4 }); db.on('error', () => {});
  const q = async (t, p) => (await db.query(t, p)).rows;
  const servers = [];

  async function serve(extra = {}) {
    const port = await freePort(); const log = [];
    const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: os.tmpdir(), TMP: os.tmpdir(), HOME: dir, NODE_ENV: 'test', PORT: String(port),
      DATABASE_URL: url('marvel_app'), MIGRATE_DATABASE_URL: url('marvel_owner'), JWT_SECRET: 'test-only-jwt-secret-000000000000', AUDIT_SECRET: 'test-only-audit-secret',
      DSSP_BASE_URL: 'http://localhost:9', CRON_SECRET: 'test-only-cron-secret', ...extra };
    const p = spawn(process.execPath, ['-r', path.join(HERE, 'preload.cjs'), path.join(ROOT, 'server/index.js')], { cwd: dir, env }); // cwd has no .env, so real keys are never loaded
    p.stdout.on('data', (d) => log.push(String(d))); p.stderr.on('data', (d) => log.push(String(d)));
    servers.push(p);
    const base = `http://localhost:${port}`;
    for (let i = 0; ; i++) { try { if ((await fetch(base + '/api/health')).ok) break; } catch { /* starting */ } if (i > 150 || p.exitCode != null) throw new Error('server did not start: ' + log.join('')); await sleep(100); }
    return { base, log };
  }
  const main = await serve();

  // ── fake people ──
  const hash = bcrypt.hashSync(PW, 4); const ids = {};
  const add = async (username, role, name) => (ids[username] = (await q(`INSERT INTO users (username,password_hash,role,full_name,must_change_password,phone,email) VALUES ($1,$2,$3,$4,false,'08031234567',$5) RETURNING id`, [username, hash, role, name || 'Fake ' + username, username + '@example.test']))[0].id);
  for (const [u, r] of [['dev', 'developer'], ['ceo', 'ceo'], ['admin', 'admin'], ['admin2', 'admin'], ['rec', 'receptionist'], ['rec2', 'receptionist'], ['ins', 'instructor'], ['ins2', 'instructor']]) await add(u, r);
  const course = (await q(`SELECT * FROM courses ORDER BY id LIMIT 1`))[0];
  let n = 0;
  const student = async (username, instructor = 'ins') => {
    const sid = await add(username, 'student'); const code = `MDS27-${String(9000 + ++n)}`;
    await q(`INSERT INTO student_profiles (user_id, student_code, certificate_name, course_id, instructor_id, start_date, notes, transmission) VALUES ($1,$2,$3,$4,$5,'2027-01-01','PRIVATE staff note','both')`, [sid, code, 'Fake ' + username, course.id, ids[instructor]]);
    await q(`INSERT INTO charges (student_id, kind, description, amount) VALUES ($1,'course','Course fee',$2)`, [sid, course.fee]);
    return { id: sid, code };
  };
  const A = await student('stua', 'ins'); const B = await student('stub', 'ins2');
  await q(`INSERT INTO settings (key,value) VALUES ('bank', '{"bank_name":"Fake Bank","account_name":"Fake School","account_number":"0123456789"}'), ('price_list', '[{"kind":"license","description":"Licence","amount":20000}]')
           ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`);

  // ── callers ──
  const caller = (cookie = '', base = main.base) => {
    const f = async (method, p, body, headers = {}) => {
      const r = await fetch(base + '/api' + p, { method, redirect: 'manual', headers: { 'X-Requested-With': 'marvel', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(f.cookie ? { Cookie: f.cookie } : {}), ...headers },
        body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
      const buf = Buffer.from(await r.arrayBuffer()); let d = null; try { d = JSON.parse(buf.toString()); } catch { /* a file */ }
      return { s: r.status, d, text: buf.toString('utf8'), headers: r.headers, cookie: r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ') };
    };
    f.cookie = cookie; return f;
  };
  const login = async (u, base = main.base, password = PW) => {
    const f = caller('', base); const r = await f('POST', '/auth/login', { username: u, password });
    if (r.s !== 200) throw new Error(`sign-in ${u}: ${r.s} ${r.text}`);
    f.cookie = r.cookie; return f;
  };
  async function stop() {
    for (const p of servers) p.kill();
    await db.end().catch(() => {});
    try { execFileSync(path.join(bin, 'pg_ctl' + exe), ['-D', data, '-m', 'immediate', '-w', 'stop'], { stdio: 'ignore' }); } catch { pgProc.kill(); }
    for (let i = 0; i < 10; i++) { try { fs.rmSync(dir, { recursive: true, force: true }); break; } catch { await sleep(200); } }
  }
  return { base: main.base, log: main.log, q, ids, A, B, course, student, add, login, caller, serve, stop, appUrl: url('marvel_app') };
}

/** Every API route in the source code: { m, p, line, public }. */
export function routes() {
  const out = []; const dir = path.join(ROOT, 'server/routes');
  for (const f of fs.readdirSync(dir)) fs.readFileSync(path.join(dir, f), 'utf8').split('\n').forEach((l, i) => {
    const m = l.match(/^(router|pub)\.(get|post|put|patch|delete)\('([^']+)'/);
    if (m) out.push({ m: m[2].toUpperCase(), p: (f === 'auth.js' ? '/auth' : '') + m[3], at: `${f}:${i + 1}`, pub: m[1] === 'pub', perm: (l.match(/requirePerm\(([^)]+)\)/) || [])[1] || null, src: l });
  });
  return out;
}
