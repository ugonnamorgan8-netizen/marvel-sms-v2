// Sending rubbish: wrong types, huge values, injection, bad files, spreadsheet formulas.
import { test, before, after } from 'node:test'; import assert from 'node:assert/strict';
import { start, routes } from './kit.mjs';
let k, a, ceo, rec, admin, dev, ins; before(async () => { k = await start(); [a, ceo, rec, admin, dev, ins] = await Promise.all(['stua', 'ceo', 'rec', 'admin', 'dev', 'ins'].map((u) => k.login(u))); }); after(() => k?.stop());
const BAD = ['', null, -1, 0, 1e308, 2147483647, '2147483647', true, [], {}, ['a'], { a: 1 }, 'x'.repeat(5000), 'a\u0000b', "'; DROP TABLE users; --", '<img src=x onerror=alert(1)>', '../../.env', '9999-99-99', '2027-01-01T99:99', 'NaN'];
const SKIP = /logout|\/auth\/change-password|delete-pin|run-jobs|backup|tools\/|\/auth\/login|\/auth\/forgot|\/auth\/reset|parse-pdf|\/uploads$|maintenance|assistant\/chat/;
// The field names a route reads, taken from its own source code, so the rubbish reaches the real code.
import fs from 'node:fs';
const FIELDS = { student_id: 1, amount: 100, method: 'cash', paid_on: '2027-01-01', payer_name: 'x', description: 'hello', kind: 'other', category: 'Fuel', spent_on: '2027-01-01', scheduled_at: '2027-02-01T10:00', reason: 'because', title: 'hi', body: 'hello', audience: 'user', full_name: 'Fake Person', name: 'Thing', status: 'active', status2: 1, role: 'instructor', username: 'fuzzname',
  question: 'q', options: ['a', 'b'], answer_index: 0, question_count: 1, duration_min: 30, pass_mark: 50, max_attempts: 1, fee: 1, sessions_required: 1, duration_days: 1, label: 'x', mood: 3, achievements: 'x', about: 'school', rating: 5, comment: 'good', notes: 'good notes', skill_rating: 3, training_status: 'enrolled', decision: 'approved', text: 'hello there world' };
const EXTRA = ['vehicle_id', 'instructor_id', 'proof_id', 'target_user_id', 'target_role', 'ids', 'plan_no', 'repeat_weeks', 'day', 'upload_id', 'preset', 'expires_days', 'max_uses', 'items', 'layout', 'student_ids', 'email', 'phone', 'dob', 'course_id', 'start_date', 'categories', 'background_upload_id', 'topic', 'note', 'active', 'all', 'approvals', 'changes', 'pin', 'sql', 'choice', 'question_id', 'work_days', 'office'];
const noCrash = (r, what) => (r.s >= 500 && ![502, 503].includes(r.s) ? [`${what} → ${r.s} ${r.text.slice(0, 120)}`] : []);

test('rubbish in any field never crashes the server', async () => {
  const src = (r) => { const [f, l] = r.at.split(':'); const t = fs.readFileSync(new URL('../server/routes/' + f, import.meta.url), 'utf8').split('\n'); let e = +l; while (e < t.length && !/^router\.|^pub\./.test(t[e]) && e - l < 60) e++; return t.slice(l - 1, e).join('\n'); };
  const people = { ceo, rec, admin, dev, a, ins }; const crashes = []; const ids = { students: k.A.id, staff: k.ids.ins2 }; const jobs = [];
  for (const r of routes()) { if (r.m === 'GET' || r.pub || SKIP.test(r.p)) continue; const code = src(r);
    const who = /role !== 'student'|reviews\.write/.test(code) ? 'a' : /^\/dev/.test(r.p) ? 'dev' : /attendance\.clock|dailyreport\.write/.test(code) ? 'ins' : 'ceo'; const p = r.p.replace(/:id/g, () => (/students/.test(r.p) ? ids.students : /staff|access/.test(r.p) ? ids.staff : 1)).replace(':action', 'activate').replace(':key', 'school').replace(':table', 'courses').replace(':cmd', 'attendance');
    const shared = /studentFields|examFields|vehicleFields|courseFields|questionFields/.test(code); const names = [...Object.keys(FIELDS), ...EXTRA].filter((n) => shared || new RegExp(`\\b${n}\\b`).test(code)).slice(0, 14);
    const good = { ...FIELDS, student_id: k.A.id }; if (/\/staff/.test(r.p)) good.username = 'fuzz' + jobs.length;
    jobs.push([who, r.m, p, undefined], [who, r.m, p, '[]'], [who, r.m, p, '{"a":'], [who, r.m, p, 'null']); for (const [i, n] of names.entries()) for (let j = 0; j < 5; j++) jobs.push([who, r.m, p, { ...good, [n]: BAD[(i * 5 + j + jobs.length) % BAD.length] }]); }
  const cnt = {}; const run = jobs.filter(([w]) => (cnt[w] = (cnt[w] || 0) + 1) < 1400);
  await Promise.all(Array.from({ length: 8 }, async () => { for (let j; (j = run.pop());) crashes.push(...noCrash(await people[j[0]](j[1], j[2], j[3]), `${j[1]} ${j[2]} ${JSON.stringify(j[3])?.slice(0, 0)}`)); }));
  assert.deepEqual([...new Set(crashes)].sort(), []);
});
test('ids that do not exist, bad dates and hidden characters give a clear refusal, not a crash', async () => {
  const at = '2027-02-01T10:00'; const bad = []; const s = (await rec('POST', '/sessions', { student_id: k.A.id, scheduled_at: at })).s; assert.equal(s, 201); const les = (await k.q('SELECT max(id) id FROM training_sessions'))[0].id;
  for (const [c, m, p, b] of [[rec, 'POST', '/sessions', { student_id: k.A.id, scheduled_at: '2027-02-02T10:00', instructor_id: 999999 }], [rec, 'POST', '/sessions', { student_id: k.A.id, scheduled_at: '2027-02-03T10:00', vehicle_id: 999999 }], [rec, 'POST', '/sessions', { student_id: k.A.id, scheduled_at: '2027-02-31T10:00' }], [rec, 'PUT', `/sessions/${les}`, { scheduled_at: 'tomorrow' }], [rec, 'PUT', `/sessions/${les}`, { scheduled_at: '2027-02-31T10:00' }],
    [rec, 'POST', '/expenses', { category: 'x', description: 'x', amount: 5, spent_on: '2027-01-01', vehicle_id: 999999 }], [rec, 'POST', '/expenses', { category: 'x', description: 'x', amount: 5, spent_on: '2027-01-01', proof_id: 999999 }], [a, 'POST', '/notifications/read', { ids: [999999] }], [ceo, 'POST', '/notifications', { title: 'x', body: 'x', audience: 'user', target_user_id: 999999 }],
    [a, 'POST', '/reviews', { about: 'school', rating: 5, comment: 'a\u0000bcd' }], [a, 'PUT', '/auth/profile', { phone: '', email: 'a\u0000@b.com' }], [rec, 'GET', '/students?q=%00'], [ceo, 'GET', '/audit?q=%00'], [rec, 'GET', '/payments?q[a]=1&status[]=x'], [ceo, 'GET', '/audit?entity[]=x&q[]=1']]) { const r = await c(m, p, b); if (r.s >= 500) bad.push(`${m} ${p} ${JSON.stringify(b)} → ${r.s}`); }
  assert.deepEqual(bad, []);
  assert.ok((await rec('POST', '/sessions', { student_id: k.A.id, scheduled_at: '2027-02-05T10:00', instructor_id: k.ids.ceo })).s === 400, 'a lesson can be given to someone who is not an instructor');
});
test('a visitor who is not signed in cannot crash the server or fill the error log', async () => {
  const out = k.caller(); const n = async () => Number((await k.q('SELECT count(*) n FROM error_log'))[0].n); const before = await n(); const bad = [];
  for (const p of ['/auth/login', '/auth/forgot', '/auth/reset', '/public/enquiries', '/auth/change-password', '/public/enrol/' + 'A'.repeat(20)]) for (const b of [undefined, '[]', '{"x":', { username: 'a\u0000b', password: 'abc' }, { username: { a: 1 }, password: [1] }, { token: 'a\u0000', password: 'Abcdefg1' }]) { const r = await out('POST', p, b); if (r.s >= 500) bad.push(`${p} ${JSON.stringify(b)} → ${r.s}`); }
  assert.deepEqual(bad, []); assert.equal(await n(), before);
});
test('database commands typed into search boxes do nothing', async () => {
  const users = Number((await k.q('SELECT count(*) n FROM users'))[0].n);
  for (const q of ["' OR 1=1 --", "'; DROP TABLE users; --", "%' UNION SELECT password_hash FROM users --"]) for (const [c, p] of [[rec, '/students?q='], [rec, '/payments?q='], [rec, '/payments?status='], [ceo, '/audit?q='], [ceo, '/audit?entity='], [rec, '/sessions?status='], [dev, '/dev/db/rows/users?q='], [ceo, '/dev/accounts?q=']]) { const r = await c('GET', p + encodeURIComponent(q)); assert.ok(r.s < 500 && !/\$2[aby]\$/.test(r.text), p + q); if (p === '/students?q=') assert.deepEqual(r.d, []); }
  assert.equal(Number((await k.q('SELECT count(*) n FROM users'))[0].n), users); assert.ok((await dev('GET', '/dev/db/rows/constructor')).s < 500);
});
test('another website cannot make changes using someone\'s open session', async () => {
  const r = await fetch(k.base + '/api/auth/logout-all', { method: 'POST', headers: { Cookie: a.cookie, Origin: 'https://evil.example' } }); assert.equal(r.status, 403); assert.equal(r.headers.get('access-control-allow-origin'), null);
  const pre = await fetch(k.base + '/api/auth/profile', { method: 'OPTIONS', headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'PUT', 'Access-Control-Request-Headers': 'x-requested-with' } }); assert.equal(pre.headers.get('access-control-allow-origin'), null);
});
test('server files cannot be reached through the address bar', async () => {
  const http = await import('node:http'); const u = new URL(k.base);
  for (const p of ['/../package.json', '/..%2fpackage.json', '/%2e%2e/server/app.js', '/js/..%5c..%5cpackage.json', '/.env', '//etc/passwd']) { const t = await new Promise((r) => http.get({ host: u.hostname, port: u.port, path: p }, (x) => { let b = ''; x.on('data', (d) => (b += d)); x.on('end', () => r(b)); })); assert.ok(!/"dependencies"|require\('express'\)|DATABASE_URL/.test(t), p); }
});
test('wrong or oversized uploads are refused', async () => {
  const d = (m, b) => ({ data: `data:${m};base64,${Buffer.from(b).toString('base64')}` }); const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  for (const [n, b] of [['html', d('text/html', '<script>alert(1)</script>')], ['svg', d('image/svg+xml', '<svg onload=alert(1)>')], ['html called png', d('image/png', '<script>alert(1)</script>')], ['exe called pdf', d('application/pdf', 'MZ\x90')], ['3.5 MB', d('image/png', Buffer.concat([PNG, Buffer.alloc(3.5 * 1048576)]))], ['empty', {}], ['number', { data: 5 }]]) assert.equal((await a('POST', '/uploads', b)).s, 400, n);
  assert.equal((await a('POST', '/uploads', { data: 'x'.repeat(6 * 1048576) })).s, 413); assert.equal((await a('POST', '/uploads', { ...d('image/png', PNG), purpose: 'certificate' })).s, 403);
  const ok = await a('POST', '/uploads', d('image/png', PNG)); const f = await a('GET', '/uploads/' + ok.d.id); assert.match(f.headers.get('content-security-policy'), /sandbox/); assert.equal(f.headers.get('x-content-type-options'), 'nosniff');
});
test('spreadsheet exports do not run formulas typed by students', async () => {
  await k.q(`UPDATE student_profiles SET address='=HYPERLINK("http://evil.example","Click")', certificate_name='@SUM(1+1)' WHERE user_id=$1`, [k.A.id]); await k.q(`UPDATE users SET phone='+2348031234567' WHERE id=$1`, [k.A.id]);
  const t = (await admin('GET', '/reports/students.csv')).text; const cells = t.replace(/^\uFEFF/, '').split(/[\n,]/).map((c) => c.replace(/^"/, '')); assert.deepEqual(cells.filter((c) => /^[=@\t\r]/.test(c) || /^[+-](?![\d. ]*$)/.test(c)), []); assert.ok(t.includes('+2348031234567'));
});
test('a tiny file that unpacks into a gigantic picture is not opened by the receipt reader', async () => {
  const { createRequire } = await import('node:module'); const { pixels, MAX_PIXELS, readAmount } = createRequire(import.meta.url)('../server/receipt.js');
  const png = (w, h) => { const b = Buffer.alloc(64); b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); return b; };
  const jpg = (w, h) => { const b = Buffer.alloc(40); b.set([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 17, 8]); b.writeUInt16BE(h, 13); b.writeUInt16BE(w, 15); return b; };
  const webp = (w, h) => { const b = Buffer.alloc(40); b.write('RIFF', 0); b.write('WEBPVP8X', 8); b.writeUIntLE(w - 1, 24, 3); b.writeUIntLE(h - 1, 27, 3); return b; };
  for (const [mime, f] of [['png', png], ['jpeg', jpg], ['webp', webp]]) { assert.equal(pixels(f(1080, 2400)), 1080 * 2400, mime); assert.ok(pixels(f(12000, 12000)) > MAX_PIXELS); const t = Date.now(); assert.equal(await readAmount(f(12000, 12000), 'image/' + mime), null); assert.ok(Date.now() - t < 500, mime); }
});
test('nothing above asked for a second database connection while holding one', () => {
  assert.deepEqual([...new Set(k.log.join('').split('\n').filter((l) => l.startsWith('SECOND CONNECTION')))], []);
});
