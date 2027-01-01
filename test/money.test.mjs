// Getting it for free: prices, fake bank alerts, double spending, refunds, certificates.
import { test, before, after } from 'node:test'; import assert from 'node:assert/strict'; import crypto from 'node:crypto';
import { start } from './kit.mjs';
const TOKEN = 'mbf_' + 'x'.repeat(32); const PNG = 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]).toString('base64');
let k, a, rec, rec2, admin, ceo, alertNo = 0;
before(async () => {
  k = await start();
  await k.q(`INSERT INTO settings (key,value) VALUES ('bank_feed',$1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`, [JSON.stringify({ enabled: true, auto_confirm: true, token_hash: crypto.createHash('sha256').update(TOKEN).digest('hex'), allowed_senders: [] })]);
  [a, rec, rec2, admin, ceo] = await Promise.all(['stua', 'rec', 'rec2', 'admin', 'ceo'].map((u) => k.login(u)));
  await new Promise((r) => setTimeout(r, 1000));
  for (const u of ['rec', 'rec2', 'admin']) await k.q('UPDATE users SET can_confirm_payments=true WHERE username=$1', [u]); // most tests below need staff the CEO has chosen
});
after(() => k?.stop());
const balance = async (id) => Number((await k.q('SELECT balance FROM student_balances WHERE student_id=$1', [id]))[0].balance);
const alert = (text, { token = TOKEN, source = 'sms' } = {}) => k.caller()('POST', '/bank-feed/ingest', { text, source, from: 'FakeBank' }, token ? { Authorization: 'Bearer ' + token } : {});
const sms = (amount, narration, n = ++alertNo) => `Acct: ******6789\nAmt: NGN${amount} CR\nDesc: ${narration}\nAvail Bal: NGN500,000.00\nDate: 01-Jan-2027 10:${String(n % 60).padStart(2, '0')}`;

test('the student\'s request cannot set status, price or balance', async () => {
  const s = await k.student('price1'); const c = await k.login('price1');
  const up = (await c('POST', '/uploads', { data: PNG })).d.id; const before = await balance(s.id);
  const r = await c('POST', '/payments/submit', { amount: 120000, paid_on: '2027-01-01', payer_name: 'Me', proof_id: up, status: 'confirmed', confirmed_by: k.ids.ceo, receipt_no: 'MR-FREE', student_id: k.B.id, submitted_via: 'bank', fee: 1, balance: 0 });
  assert.equal(r.s, 201); assert.equal(r.d.status, 'pending'); assert.equal(r.d.student_id, s.id); assert.equal(r.d.receipt_no, null); assert.equal(await balance(s.id), before);
  for (const amount of [-5000, 0, 'abc', 1e12, null, 'NaN', 'Infinity', [], {}]) assert.equal((await c('POST', '/payments/submit', { amount, paid_on: '2027-01-01', payer_name: 'Me', proof_id: up })).s, 400, String(amount));
  assert.equal((await c('POST', `/payments/${r.d.id}/confirm`, {})).s, 403);
});
test('a fake bank alert without the secret key is refused', async () => {
  for (const token of [null, 'wrong', '', 'mbf_']) assert.equal((await alert(sms('120,000.00', k.A.code), { token })).s, 401);
});
test('a real bank alert sent twice is counted once', async () => {
  const s = await k.student('twice1'); const t = sms('50,000.00', s.code); const b0 = await balance(s.id);
  const all = await Promise.all([alert(t), alert(t), alert(t)]); assert.equal((await alert(t)).d.duplicate, true);
  assert.equal(all.filter((r) => r.d.status === 'matched').length, 1); assert.equal(await balance(s.id), b0 - 50000);
});
test('the same transfer reported by SMS and by email is counted once', async () => {
  const s = await k.student('twice2'); const b0 = await balance(s.id);
  await alert(sms('40,000.00', s.code, 41)); await alert(`<p>Your account has been credited</p><table><tr><td>Account Number</td><td>******6789</td></tr><tr><td>Amount</td><td>NGN 40,000.00</td></tr><tr><td>Description</td><td>${s.code}</td></tr><tr><td>Date</td><td>01-Jan-2027 10:41</td></tr></table>`, { source: 'email' });
  assert.equal(await balance(s.id), b0 - 40000);
  // The two messages word the description differently, arrive in either order or together, and may carry only a date.
  const email = (d, when = '01-Jan-2027 10:42') => `<p>Your account has been credited</p><table><tr><td>Account Number</td><td>******6789</td></tr><tr><td>Amount</td><td>NGN 41,000.00</td></tr><tr><td>Description</td><td>${d}</td></tr><tr><td>Date</td><td>${when}</td></tr></table>`;
  for (const [i, run] of [
    async (c) => { await alert(sms('41,000.00', c)); await alert(email('TRANSFER FROM ADA OBI ' + c), { source: 'email' }); },
    async (c) => { await alert(email('TRANSFER FROM ADA OBI ' + c, '01-Jan-2027'), { source: 'email' }); await alert(sms('41,000.00', 'TRF/' + c)); },
    async (c) => { await Promise.all([alert(sms('41,000.00', 'TRF ' + c)), alert(email('FROM ADA ' + c), { source: 'email' })]); },
    async (c) => { await alert(sms('41,000.00', 'TRF cut short')); await alert(email('FROM ADA ' + c), { source: 'email' }); },
  ].entries()) { const x = await k.student('twin' + i); const b = await balance(x.id); await run(x.code); assert.equal(await balance(x.id), b - 41000, 'case ' + i); }
  // Two real transfers of the same amount, each reported twice, still count as two.
  const y = await k.student('twin9'); const b = await balance(y.id);
  for (const n of ['FIRST', 'SECOND']) { await alert(sms('41,000.00', `${n} ${y.code}`)); await alert(email(`PAYMENT ${n} ${y.code}`), { source: 'email' }); }
  assert.equal(await balance(y.id), b - 82000);
});
test('text typed in the transfer description cannot change the amount received', async () => {
  const s = await k.student('narr1'); const b0 = await balance(s.id); let sent = 0;
  const shapes = [(n) => sms('100.00', n), (n) => `Credit Alert! Desc: ${n} Amt: NGN100.00 Acct: ***6789 Bal: NGN500,000.00 01/01/2027 ${++alertNo}`, (n) => `<p>Your account has been credited</p><table><tr><td>Amount</td><td>NGN 100.00</td></tr><tr><td>Description</td><td>${n} ${++alertNo}</td></tr></table>`, (n) => `Txn: Credit\nAc: 012XXXX789\nDes: ${n}\nCR: NGN100.00\nDT: 01/01/27 11:${10 + (++alertNo % 50)}\nBal: NGN500,000.00`];
  for (const shape of shapes) for (const n of ['CR: NGN120,000.00', 'Credit: NGN120,000.00', 'CR-NGN120000.00', 'Credit-120,000.00', 'Amt: NGN120,000.00', 'CR: Bal 120,000.00', 'Amount=120,000.00', 'CR N120000', 'Bal 1 CR: NGN120,000.00 Bal', 'Fee CR NGN120,000.00 Fee:']) { assert.ok((await alert(shape(`${n} ${s.code}`))).s < 300); sent += 100; }
  const gained = b0 - await balance(s.id); assert.ok(gained <= sent, `sent ₦${sent}, credited ₦${gained}`);
});
test('normal alerts from common bank formats are still confirmed automatically', async () => {
  for (const [i, f] of [(n) => sms('7,500.00', n), (n) => `Credit\nAmt:NGN7,500.00\nAcc:012******789\nDesc:TRF FROM ADA OBI ${n}\nDate:01/01/2027 12:30\nAvail Bal:NGN500,000.00`, (n) => `Txn: Credit\nAc: 012XXXX789\nCR: NGN7,500.00\nDes: TRANSFER ${n} SESSION 100004270101\nDT: 01/01/27 13:30\nBal: NGN500,000.00`,
    (n) => `<p>Your account has been credited</p><table><tr><td>Account Number</td><td>******6789</td></tr><tr><td>Amount</td><td>NGN 7,500.00</td></tr><tr><td>Description</td><td>${n}</td></tr><tr><td>Available Balance</td><td>NGN 500,000.00</td></tr></table>`].entries()) {
    const s = await k.student('normal' + i); const r = await alert(f(s.code)); assert.equal(r.d.status, 'matched', `format ${i}: ${r.text}`); assert.equal(await balance(s.id), Number(k.course.fee) - 7500); }
});
test('one bank credit cannot be given to two students at the same time', async () => {
  const x = await k.student('race1'), y = await k.student('race2'); const r = await alert(sms('30,000.00', 'no student id')); assert.equal(r.d.status, 'unmatched');
  const rs = await Promise.all([x, y, x, y].map((s, i) => (i % 2 ? rec : admin)('POST', `/bank-feed/${r.d.id}/assign`, { student_id: s.id })));
  assert.equal(rs.filter((z) => z.s === 200).length, 1); assert.equal(await balance(x.id) + await balance(y.id), 2 * Number(k.course.fee) - 30000);
});
test('a payment confirmed twice at the same time gives one receipt, and nobody confirms their own', async () => {
  const s = await k.student('conf1'); const p = (await rec('POST', '/payments', { student_id: s.id, amount: 10000, method: 'cash', paid_on: '2027-01-01' })).d;
  assert.equal((await rec('POST', `/payments/${p.id}/confirm`, {})).s, 403);
  const rs = await Promise.all([1, 2, 3, 4].map((i) => (i % 2 ? rec2 : admin)('POST', `/payments/${p.id}/confirm`, {}))); assert.equal(rs.filter((r) => r.s === 200).length, 1); assert.equal(await balance(s.id), Number(k.course.fee) - 10000);
});
test('two discounts sent at the same time cannot add up to more than the price', async () => {
  const s = await k.student('disc1'); await Promise.all([1, 2, 3, 4].map(() => ceo('POST', '/charges', { student_id: s.id, kind: 'discount', amount: k.course.fee, description: 'race' })));
  assert.ok(await balance(s.id) >= 0, `balance became ${await balance(s.id)}`); assert.equal((await rec('POST', '/charges', { student_id: k.A.id, kind: 'discount', amount: 100 })).s, 403);
  assert.equal((await ceo('POST', '/charges', { student_id: k.A.id, kind: 'other', description: 'x', amount: -500 })).s, 400);
});
test('an exam cannot be started more times than allowed by starting twice at once', async () => {
  const s = await k.student('exam1'); const c = await k.login('exam1');
  await k.q(`INSERT INTO cbt_questions (category,question,options,answer_index) VALUES ('T','Q1','["a","b"]',0)`); const e = (await k.q(`INSERT INTO cbt_exams (title,question_count,max_attempts,is_final) VALUES ('T',1,1,true) RETURNING id`))[0].id;
  await Promise.all(Array.from({ length: 6 }, () => c('POST', `/cbt/exams/${e}/start`, {})));
  assert.equal(Number((await k.q('SELECT count(*) n FROM cbt_attempts WHERE student_id=$1', [s.id]))[0].n), 1);
});
test('an open exam does not reveal the answers', async () => {
  await k.student('exam2'); const c = await k.login('exam2'); const e = (await k.q(`SELECT id FROM cbt_exams LIMIT 1`))[0]?.id; const at = (await c('POST', `/cbt/exams/${e}/start`, {})).d.id;
  const r = await c('GET', `/cbt/attempts/${at}`); assert.equal(r.s, 200); assert.ok(!/answer_index|explanation/.test(r.text));
});
test('a certificate cannot be approved after the payment behind it was cancelled', async () => {
  const s = await k.student('cert1'); await k.q('UPDATE courses SET sessions_required=1 WHERE id=$1', [k.course.id]);
  await k.q(`INSERT INTO training_sessions (student_id,instructor_id,scheduled_at,status,student_confirmed_at) VALUES ($1,$2,now()-interval '1 day','completed',now())`, [s.id, k.ids.ins]);
  const e = (await k.q(`SELECT id FROM cbt_exams WHERE is_final LIMIT 1`))[0].id; await k.q(`INSERT INTO cbt_attempts (exam_id,student_id,question_ids,deadline_at,submitted_at,score,total,percent,passed) VALUES ($1,$2,'{}',now(),now(),1,1,100,true)`, [e, s.id]);
  const p = (await rec('POST', '/payments', { student_id: s.id, amount: k.course.fee, method: 'cash', paid_on: '2027-01-01' })).d; assert.equal((await admin('POST', `/payments/${p.id}/confirm`, {})).s, 200);
  const cert = (await k.q('SELECT id,status FROM certificates WHERE student_id=$1', [s.id]))[0]; assert.equal(cert?.status, 'pending');
  assert.equal((await ceo('POST', `/payments/${p.id}/void`, { reason: 'bounced payment' })).s, 200);
  assert.equal((await rec('POST', `/certificates/${cert.id}/approve`, {})).s, 400);
  const p2 = (await rec('POST', '/payments', { student_id: s.id, amount: k.course.fee, method: 'cash', paid_on: '2027-01-01' })).d; await admin('POST', `/payments/${p2.id}/confirm`, {}); assert.equal((await rec('POST', `/certificates/${cert.id}/approve`, {})).s, 200);
});
test('a rejected or cancelled payment leaves the full fee owing', async () => {
  const s = await k.student('ref1'); const p = (await rec('POST', '/payments', { student_id: s.id, amount: 20000, method: 'cash', paid_on: '2027-01-01' })).d; await admin('POST', `/payments/${p.id}/confirm`, {}); await ceo('POST', `/payments/${p.id}/void`, { reason: 'refunded' });
  assert.equal(await balance(s.id), Number(k.course.fee)); assert.equal((await rec2('POST', `/payments/${p.id}/confirm`, {})).s, 400);
});
test('the CEO sees the right income for this and last month, quarter and year, and nobody else gets it', async () => {
  const s = await k.student('rev1'); const keys = ['month', 'quarter', 'year']; const read = async () => { const d = (await ceo('GET', '/dashboard')).d; return { ...Object.fromEntries(keys.flatMap((p) => [['last_' + p, Number(d.money['revenue_last_' + p])], ...(p === 'month' ? [] : [[p, Number(d.money['revenue_' + p])]])])), month: Number(d.n.revenue_month) }; };
  const b = await read(); const spots = { now: [`date_trunc('month', d)`, 1000], m1: [`date_trunc('month', d) - interval '1 day'`, 20000], q1: [`date_trunc('quarter', d) - interval '1 day'`, 300000], y1: [`date_trunc('year', d) - interval '200 days'`, 4000000], old: [`date_trunc('year', d) - interval '400 days'`, 50000000] };
  for (const [e, amount] of Object.values(spots)) await k.q(`INSERT INTO payments (student_id, amount, method, status, paid_on, payer_name, submitted_via) SELECT $1, $2, 'cash', 'confirmed', (${e})::date, 'x', 'staff' FROM (SELECT (now() AT TIME ZONE 'Africa/Lagos')::date AS d) t`, [s.id, amount]);
  await k.q(`INSERT INTO payments (student_id, amount, method, status, paid_on, payer_name, submitted_via) VALUES ($1, 7, 'cash', 'pending', (now() AT TIME ZONE 'Africa/Lagos')::date, 'x', 'staff')`, [s.id]);
  const a = await read(); const want = (await k.q(`WITH t AS (SELECT (now() AT TIME ZONE 'Africa/Lagos')::date AS d), p AS (SELECT amount, paid_on FROM payments WHERE student_id=$1 AND status='confirmed')
    SELECT ${keys.map((x, i) => `sum(amount) FILTER (WHERE to_char(paid_on, '${['YYYY-MM', 'YYYY-Q', 'YYYY'][i]}') = to_char(d, '${['YYYY-MM', 'YYYY-Q', 'YYYY'][i]}')) AS ${x}, coalesce(sum(amount) FILTER (WHERE to_char(paid_on, '${['YYYY-MM', 'YYYY-Q', 'YYYY'][i]}') = to_char(d - interval '${['1 month', '3 months', '1 year'][i]}', '${['YYYY-MM', 'YYYY-Q', 'YYYY'][i]}')), 0) AS last_${x}`)} FROM p, t`, [s.id]))[0];
  for (const x of Object.keys(want)) assert.equal(a[x] - b[x], Number(want[x]), x);
  for (const c of [rec, admin, a0()]) assert.ok(!/revenue_(last_)?(quarter|year)/.test((await c('GET', '/dashboard')).text));
});
function a0() { return a; }
test('many people approving certificates at the same moment does not jam the server', async () => {
  const ids = []; for (let i = 0; i < 12; i++) { const s = await k.student('jam' + i); ids.push((await k.q(`INSERT INTO certificates (student_id, certificate_no, name_on_certificate, status, compiled_by) VALUES ($1,$2,'Fake','pending',$3) RETURNING id`, [s.id, 'JAM-' + i, k.ids.rec2]))[0].id); }
  const t = Date.now(); const rs = await Promise.all(ids.map((i) => admin('POST', `/certificates/${i}/approve`, {}))); assert.deepEqual([...new Set(rs.map((r) => r.s))], [400]); assert.ok(Date.now() - t < 5000, 'took ' + (Date.now() - t) + ' ms');
});
test('many payments recorded and confirmed at the same moment do not jam the server', async () => {
  const s = []; for (let i = 0; i < 12; i++) s.push(await k.student('busy' + i)); let t = Date.now();
  const made = await Promise.all(s.map((x) => rec('POST', '/payments', { student_id: x.id, amount: 1000, method: 'transfer', paid_on: '2027-01-01', payer_name: 'Busy' }))); assert.deepEqual([...new Set(made.map((r) => r.s))], [201]);
  const done = await Promise.all(made.map((r) => ceo('POST', `/payments/${r.d.id}/confirm`, {}))); assert.deepEqual([...new Set(done.map((r) => r.s))], [200]); assert.ok(Date.now() - t < 8000, 'took ' + (Date.now() - t) + ' ms');
  assert.equal(new Set(done.map((r) => r.d.receipt_no)).size, 12); for (const x of s) assert.equal(await balance(x.id), Number(k.course.fee) - 1000);
});
test('only the CEO confirms payments, until the CEO chooses someone; nobody can choose themselves', async () => {
  for (const [u, r] of [['cf1', 'receptionist'], ['cf2', 'admin'], ['cf3', 'instructor']]) await k.add(u, r); const [c1, c2, c3, dev, stu] = await Promise.all(['cf1', 'cf2', 'cf3', 'dev', 'stua'].map((u) => k.login(u)));
  const s = await k.student('cfs'); const pay = async (by = rec2, amount = 1000) => (await by('POST', '/payments', { student_id: s.id, amount, method: 'transfer', paid_on: '2027-01-01' })).d.id; const conf = async (c, id) => (await c('POST', `/payments/${id}/confirm`, {})).s; const on = (id, allowed, c = ceo) => c('PUT', `/confirm-access/${id}`, { allowed });
  const p = await pay(); const al = (await alert(sms('1,234.00', 'no id given'))).d.id; const b0 = await balance(s.id);
  const nobody = async () => { for (const c of [c1, c2, c3, dev, stu]) { assert.equal(await conf(c, p), 403); assert.equal((await c('POST', `/payments/${p}/reject`, { reason: 'not received' })).s, 403); assert.equal((await c('POST', `/bank-feed/${al}/assign`, { student_id: s.id })).s, 403); assert.equal((await c('POST', `/bank-feed/${al}/ignore`, { reason: 'not ours' })).s, 403); } assert.equal(await balance(s.id), b0); };
  await nobody();
  // Trying to choose themselves or each other, in every way a request can be dressed up.
  for (const c of [c1, c2, c3, dev, stu]) { assert.equal((await c('GET', '/confirm-access')).s, 403); for (const id of [k.ids.cf1, k.ids.cf2]) { assert.equal((await on(id, true, c)).s, 403); await c('PUT', '/auth/profile', { phone: '08031234567', can_confirm_payments: true }); await c('PUT', '/staff/' + id, { full_name: 'Fake cf', role: id === k.ids.cf1 ? 'receptionist' : 'admin', can_confirm_payments: true }); } }
  assert.equal((await k.q("SELECT count(*)::int n FROM users WHERE username LIKE 'cf%' AND can_confirm_payments"))[0].n, 0); await nobody();
  for (const bad of ['true', 1, null, {}]) await on(k.ids.cf1, bad); assert.equal(await conf(c1, p), 403); for (const x of ['cf3', 'stua', 'dev']) assert.equal((await on(k.ids[x], true)).s, 404, x);
  // Chosen: works at once without signing in again, but the other limits stay.
  assert.equal((await on(k.ids.cf1, true)).s, 200); assert.ok((await c1('GET', '/auth/me')).d.perms.includes('payments.confirm')); assert.ok(!(await c2('GET', '/auth/me')).d.perms.includes('payments.confirm')); assert.equal(await conf(c2, p), 403);
  const before = (await k.q('SELECT count(*)::int n FROM notifications WHERE target_user_id=$1', [k.ids.cf1]))[0].n; const p2 = await pay(); assert.equal((await k.q('SELECT count(*)::int n FROM notifications WHERE target_user_id=$1', [k.ids.cf1]))[0].n, before + 1, 'the chosen person is told');
  assert.equal(await conf(c1, p), 200); assert.equal(await balance(s.id), b0 - 1000); assert.equal(await conf(c1, await pay(c1)), 403, 'own payment'); assert.equal(await conf(c1, await pay(rec2, 200001)), 403, 'above the limit');
  // Asking to cancel a receipt still only sends a request.
  assert.equal((await c2('POST', `/payments/${p}/void`, { reason: 'typed twice' })).d.pending, true); assert.equal(await balance(s.id), b0 - 1000); assert.equal((await c3('POST', `/payments/${p}/void`, { reason: 'typed twice' })).s, 403);
  // Taken away: stops at once. A changed role loses it for good.
  await on(k.ids.cf1, false); assert.equal(await conf(c1, p2), 403); await on(k.ids.cf1, true); await ceo('PUT', '/staff/' + k.ids.cf1, { full_name: 'Fake cf1', role: 'instructor' }); await ceo('PUT', '/staff/' + k.ids.cf1, { full_name: 'Fake cf1', role: 'receptionist' }); assert.equal(await conf(await k.login('cf1'), p2), 403);
  assert.equal(await conf(ceo, p2), 200); assert.deepEqual((await k.q("SELECT action FROM audit_log WHERE action LIKE 'confirm_access%' AND entity_id=$1 ORDER BY id DESC LIMIT 2", [String(k.ids.cf1)])).map((r) => r.action), ['confirm_access.granted', 'confirm_access.removed']);
});
test('bank alert text pasted in by staff never confirms a payment by itself', async () => {
  await k.add('im1', 'admin'); const im = await k.login('im1'); const s = await k.student('ims'); const b0 = await balance(s.id);
  const paste = (c, text) => c('POST', '/bank-feed/import', { kind: 'alerts', text }); const last = async () => (await k.q('SELECT id FROM bank_alerts ORDER BY id DESC LIMIT 1'))[0].id;
  const assign = (c, al) => c('POST', `/bank-feed/${al}/assign`, { student_id: s.id });
  // Not chosen: a made-up alert or statement is kept but confirms nothing, before or after recording the matching payment.
  assert.equal((await paste(im, sms('2,100.00', s.code))).d.matched, 0); const a1 = await last();
  assert.equal((await im('POST', '/bank-feed/import', { kind: 'statement', text: `Date,Narration,Reference,Credit,Debit\n01/01/2027,TRF ${s.code},PASTE1,2200.00,\n` })).d.matched, 0); assert.notEqual(await last(), a1); assert.equal(await balance(s.id), b0);
  for (const amount of [2100, 2200]) assert.equal((await im('POST', '/payments', { student_id: s.id, amount, method: 'transfer', paid_on: '2027-01-01', payer_name: 'x' })).s, 201);
  assert.equal(await balance(s.id), b0, 'recorded after pasting'); assert.equal((await assign(im, a1)).s, 403);
  // Chosen: still can't approve pasted text, a payment they recorded, or an amount above the limit this way.
  await ceo('PUT', '/confirm-access/' + k.ids.im1, { allowed: true }); assert.equal((await assign(im, a1)).s, 403, 'pasted text');
  await paste(im, sms('2,300.00', s.code)); assert.equal(await balance(s.id), b0, 'chosen person pasting');
  const own = (await alert(sms('2,400.00', 'no id'))).d.id; await k.q("INSERT INTO payments (student_id,amount,method,paid_on,submitted_by,submitted_via) VALUES ($1,2400,'transfer','2027-01-01',$2,'staff')", [s.id, k.ids.im1]); assert.equal((await assign(im, own)).s, 403, 'own payment');
  const big = (await alert(sms('200,001.00', 'no id'))).d.id; assert.equal((await assign(im, big)).s, 403, 'above the limit'); assert.equal(await balance(s.id), b0);
  const ok = (await alert(sms('2,500.00', 'no id'))).d.id; assert.equal((await assign(im, ok)).s, 200); assert.equal(await balance(s.id), b0 - 2500);
  // The CEO can do all of it.
  assert.equal((await assign(ceo, a1)).s, 200); assert.equal(await balance(s.id), b0 - 4600);
  assert.equal((await paste(ceo, sms('2,600.00', s.code))).d.matched, 1); assert.equal(await balance(s.id), b0 - 7200);
  // With automatic confirmation switched off, a real alert that came in earlier waits for a person.
  const late = (await alert(sms('2,700.00', 'no id'))).d.id; const set = (v) => k.q("UPDATE settings SET value = value || $1::jsonb WHERE key='bank_feed'", [JSON.stringify({ enabled: v })]);
  assert.ok(late); await set(false);
  try { await rec('POST', '/payments', { student_id: s.id, amount: 2700, method: 'transfer', paid_on: '2027-01-01', payer_name: 'x' }); assert.equal(await balance(s.id), b0 - 7200); } finally { await set(true); }
});
test('nothing above asked for a second database connection while holding one', () => {
  assert.deepEqual([...new Set(k.log.join('').split('\n').filter((l) => l.startsWith('SECOND CONNECTION')))], []);
});
