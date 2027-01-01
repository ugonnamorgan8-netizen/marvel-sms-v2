// Breaking in: signed out, other people's data, admin actions, lowered roles, file links, over-sharing.
import { test, before, after } from 'node:test'; import assert from 'node:assert/strict';
import { start, routes, sleep } from './kit.mjs';
let k, a, b, rec, admin, ceo, dev, ins, R = {};
before(async () => {
  k = await start(); [a, b, rec, admin, ceo, dev, ins] = await Promise.all(['stua', 'stub', 'rec', 'admin', 'ceo', 'dev', 'ins'].map((u) => k.login(u)));
  const B = k.B.id, one = async (t, p) => (await k.q(t, p))[0].id;
  const up = (o, p) => one(`INSERT INTO uploads (owner_id,mime,size,sha256,data,purpose) VALUES ($1,'image/png',4,'x','\\x89504e47',$2) RETURNING id`, [o, p]);
  R.doc = await up(B, 'document'); R.avatarB = await up(B, 'avatar'); R.avatarIns = await up(k.ids.ins, 'avatar'); R.signature = await up(k.ids.ceo, 'certificate');
  R.pay = await one(`INSERT INTO payments (student_id,amount,method,paid_on,submitted_via,submitted_by,proof_id,status,receipt_no,confirmed_at,flags) VALUES ($1,5000,'transfer','2027-01-01','student',$1,$2,'confirmed','MR-T1',now(),'{duplicate_proof}') RETURNING id`, [B, R.doc]);
  R.lesson = await one(`INSERT INTO training_sessions (student_id,instructor_id,scheduled_at,status) VALUES ($1,$2,now()-interval '2 hours','completed') RETURNING id`, [B, k.ids.ins2]);
  R.cert = await one(`INSERT INTO certificates (student_id,certificate_no,name_on_certificate,verify_code,status) VALUES ($1,'C-T1','Fake stub','ABCDEFGH12','approved') RETURNING id`, [B]);
  R.chat = await one(`INSERT INTO assistant_chats (user_id, engine) VALUES ($1,'local') RETURNING id`, [B]);
});
after(() => k?.stop());
const fill = (p) => p.replace(':action', 'suspend').replace(':table', 'users').replace(':key', 'bank').replace(':cmd', 'unlock').replace(':token', 'A'.repeat(20)).replace(':code', 'ZZZZZZZZ12').replace(/:id/g, '1');

test('every private route refuses a signed-out visitor', async () => {
  const out = k.caller(); const open = [];
  for (const r of routes()) { if (r.pub || ['/auth/login', '/auth/logout', '/auth/me', '/auth/forgot', '/auth/reset'].includes(r.p)) continue;
    const x = await out(r.m, fill(r.p), r.m === 'GET' ? undefined : {}); if (x.s !== 401) open.push(`${r.m} ${r.p} → ${x.s}`); }
  assert.deepEqual(open, []);
  assert.equal((await out('GET', '/auth/me')).d.user, null);
});
test('a student is refused on every staff-only route', async () => {
  const bad = []; for (const r of routes().filter((r) => r.perm && !/reviews\.write/.test(r.perm))) { const x = await a(r.m, fill(r.p), r.m === 'GET' ? undefined : {}); if (x.s !== 403) bad.push(`${r.m} ${r.p} → ${x.s}`); }
  for (const p of ['/dev/accounts', '/dev/db/tables', '/dev/tools', '/enrol-links', '/enrol-access', '/discount-access', '/confirm-access', '/lesson-plan-access']) { const x = await a('GET', p); if (x.s !== 403) bad.push(`GET ${p} → ${x.s}`); }
  for (const [m, p] of [['PUT', '/settings/bank'], ['PUT', '/settings/price_list'], ['PUT', '/settings/maintenance'], ['PUT', '/lesson-plan'], ['PUT', '/attendance/settings'], ['POST', `/payments/${R.pay}/correct`]]) { const x = await a(m, p, { on: true, amount: 1, reason: 'attack' }); if (x.s !== 403) bad.push(`${m} ${p} → ${x.s}`); }
  assert.deepEqual(bad, []);
});
test('student A cannot read or change student B\'s records', async () => {
  const B = k.B.id; const tries = [['GET', `/students/${B}`], ['GET', `/reports/statement/${B}.pdf`], ['GET', `/payments/${R.pay}`], ['GET', `/payments/${R.pay}/receipt`], ['GET', `/uploads/${R.doc}`], ['GET', `/certificates/${R.cert}/pdf`],
    ['POST', `/sessions/${R.lesson}/confirm`, {}], ['POST', `/assistant/chat/${R.chat}/decide`, { decisions: {} }], ['POST', `/assistant/chat/${R.chat}/continue`, {}], ['PUT', `/students/${B}`, { full_name: 'Hacked Name' }], ['POST', `/students/${B}/reset-password`, {}],
    ['POST', '/students/me/passport', { upload_id: R.doc }], ['PUT', '/auth/avatar', { upload_id: R.avatarB }], ['POST', '/payments/submit', { amount: 100, paid_on: '2027-01-01', payer_name: 'x', proof_id: R.doc }]];
  const bad = []; for (const [m, p, body] of tries) { const x = await a(m, p, body); if (x.s < 400 || x.s >= 500) bad.push(`${m} ${p} → ${x.s}`); }
  assert.deepEqual(bad, []);
  const mine = await a('GET', `/sessions?student_id=${B}`); assert.deepEqual(mine.d, []);
});
test('an instructor cannot open another instructor\'s student', async () => {
  for (const p of [`/students/${k.B.id}`, `/reports/statement/${k.B.id}.pdf`]) assert.equal((await ins('GET', p)).s, 403);
  assert.ok(!(await ins('GET', '/students')).d.some((s) => s.id === k.B.id));
});
test('sending role: "admin" is never saved', async () => {
  await a('PUT', '/auth/profile', { phone: '08031234567', email: 'stua@example.test', role: 'admin', status: 'active', full_name: 'Boss', can_give_discount: true, is_test: true });
  const u = (await k.q('SELECT role, full_name, can_give_discount, is_test FROM users WHERE username=$1', ['stua']))[0];
  assert.deepEqual(u, { role: 'student', full_name: 'Fake stua', can_give_discount: false, is_test: false });
  for (const role of ['ceo', 'developer', 'admin']) { assert.equal((await admin('POST', '/staff', { role, full_name: 'New Boss', username: 'boss' + role })).s, 403); assert.equal((await admin('PUT', `/staff/${k.ids.rec}`, { role, full_name: 'Fake rec' })).s, 403); }
  for (const act of ['reset-password', 'suspend', 'force-logout']) assert.equal((await admin('POST', `/staff/${k.ids.ceo}/${act}`, {})).s, 403);
});
test('suspending, demoting or signing out someone ends their open sessions', async () => {
  await k.add('temp1', 'admin'); const t = await k.login('temp1'); assert.equal((await t('GET', '/payments')).s, 200);
  await ceo('PUT', `/staff/${k.ids.temp1}`, { full_name: 'Fake temp1', role: 'instructor' }); assert.equal((await t('GET', '/payments')).s, 401);
  const t2 = await k.login('temp1'); assert.equal((await t2('GET', '/payments')).s, 403);
  await ceo('POST', `/staff/${k.ids.temp1}/suspend`, {}); assert.equal((await t2('GET', '/auth/me')).d.user, null);
  await assert.rejects(k.login('temp1'));
});
test('the certificate signature image is not open to students or instructors', async () => {
  assert.equal((await a('GET', `/uploads/${R.signature}`)).s, 403); assert.equal((await ins('GET', `/uploads/${R.signature}`)).s, 403);
  assert.equal((await ceo('GET', `/uploads/${R.signature}`)).s, 200);
});
test('a student cannot collect other students\' photos', async () => {
  assert.equal((await a('GET', `/uploads/${R.avatarB}`)).s, 403);
  assert.equal((await b('GET', `/uploads/${R.avatarB}`)).s, 200); assert.equal((await a('GET', `/uploads/${R.avatarIns}`)).s, 200); assert.equal((await rec('GET', `/uploads/${R.avatarB}`)).s, 200);
});
test('students do not receive staff-only notes or fraud flags', async () => {
  const me = await b('GET', '/students/me'); assert.equal(me.s, 200); assert.ok(!/PRIVATE staff note/.test(me.text), 'private notes sent to the student'); assert.ok(!/duplicate_proof/.test(me.text), 'fraud flags in /students/me');
  assert.ok(!/duplicate_proof/.test((await b('GET', '/payments/mine')).text), 'fraud flags in /payments/mine'); assert.ok(!/duplicate_proof/.test((await b('GET', `/payments/${R.pay}`)).text), 'fraud flags in /payments/:id');
  assert.match((await rec('GET', `/students/${k.B.id}`)).text, /PRIVATE staff note/);
});
test('an admin cannot read the CEO\'s or developer\'s sign-in history', async () => {
  for (const u of ['ceo', 'dev']) { const r = await admin('GET', `/staff/${k.ids[u]}/activity`); assert.ok(r.s === 403 || (r.d.logins.length === 0 && r.d.actions.length === 0), `${u}: ${r.s} with ${r.d?.logins?.length} sign-ins`); }
  const own = await admin('GET', `/staff/${k.ids.rec}/activity`); assert.ok(own.d.logins.length > 0); assert.ok((await ceo('GET', `/staff/${k.ids.admin}/activity`)).d.logins.length > 0);
});
test('the app\'s database account cannot delete or rewrite protected records', async () => {
  const { createRequire } = await import('node:module'); const { Pool } = createRequire(import.meta.url)('pg'); const p = new Pool({ connectionString: k.appUrl, max: 1 });
  try { for (const s of ['DELETE FROM payments', 'DELETE FROM users', 'TRUNCATE payments', 'UPDATE audit_log SET action=\'x\'', 'DELETE FROM login_events', 'DROP TABLE payments', 'UPDATE payments SET amount=1 WHERE status=\'confirmed\'', 'ALTER TABLE users ADD x int']) await assert.rejects(p.query(s), undefined, s); } finally { await p.end(); }
});
test('the developer query box cannot be tricked into reading password hashes', async () => {
  const H = /\$2[aby]\$/; const tries = ['select password_hash from users', "select set_config('role','none',true), query_to_xml('select username, password_hash, delete_pin_hash from users', true, false, '')::text as x",
    `select "set_config"('role','none',true), query_to_xml('select password_hash from users', true, false, '')::text as x`, `select U&"set\\005fconfig"('role','none',true), query_to_xml('select password_hash from users', true, false, '')::text as x`,
    `select query_to_xml('select set_'||'config(''role'',''none'',true)',true,false,'')::text as a, query_to_xml('select password_hash from users',true,false,'')::text as x`];
  for (const sql of tries) { const r = await dev('POST', '/dev/db/query', { sql }); assert.ok(!H.test(r.text), 'leaked hashes with: ' + sql); assert.equal(r.s, 400, sql); }
  assert.equal((await dev('POST', '/dev/db/query', { sql: 'select count(*) from users' })).s, 200);
});
test('the data backup has no PIN or password hashes', async () => {
  const bcrypt = (await import('bcryptjs')).default; await k.q('UPDATE users SET delete_pin_hash=$1 WHERE username=$2', [bcrypt.hashSync('5937', 4), 'ceo']);
  const r = await dev('GET', '/system/backup'); assert.equal(r.s, 200); assert.ok(!/\$2[aby]\$/.test(r.text), 'a hash is in the backup');
});
test('one-time passwords are not kept readable in the database', async () => {
  const key = 'test-key-00000001'; const r = await rec('POST', `/students/${k.B.id}/reset-password`, {}, { 'Idempotency-Key': key }); assert.equal(r.s, 200); await sleep(300);
  const row = JSON.stringify(await k.q('SELECT body FROM idempotency_keys WHERE key=$1', [key])); assert.ok(!row.includes(r.d.temp_password), 'temporary password stored as plain text');
  const again = await rec('POST', `/students/${k.B.id}/reset-password`, {}, { 'Idempotency-Key': key }); assert.equal(again.d.temp_password, r.d.temp_password); // a retry still gets the same answer
});
