// Developer tools on the System page, so routine backend work needs no code editor:
//   • Database: browse every table, search it, and edit records in the tables that are safe to edit.
//     Money, audit, sign-in, attendance and exam records can be viewed but never edited (the database
//     enforces most of this too). Every edit needs the developer's 4-digit PIN, is written to the audit
//     trail with the before and after values, and the CEO is told.
//   • Query box: read-only SQL. It runs in a READ ONLY transaction as the marvel_console role, which can't
//     read secrets (password and PIN hashes, tokens, push keys, file bytes) and can't write anything.
//   • Commands: update the database structure, send due attendance spot checks, re-read receipts,
//     clear sign-in lockouts and send a test notification.
const router = require('express').Router();
const db = require('../db');
const audit = require('../audit');
const { requirePerm } = require('../auth');
const { notify, setSetting } = require('../services');
const { h, str, bad, forbidden, notFound, HttpError } = require('../util');
const { verifyPin } = require('./accounts');

const devOnly = requirePerm('system.manage');
router.use('/dev/db', devOnly);
router.use('/dev/tools', devOnly);

// Never shown in the browser or the query box.
const HIDDEN = new Set(['password_hash', 'delete_pin_hash', 'token_hash', 'token', 'p256dh', 'auth', 'data']);
const SECRET_KEY = /hash|secret|token|password|p256dh/i;
// Tables that may be edited, and the columns in them that may not.
const BASE_LOCK = ['id', 'created_at', 'created_by'];
const EDITABLE = {
  users: [...BASE_LOCK, 'role', 'token_version', 'can_give_discount', 'can_confirm_payments', 'can_edit_plan', 'can_share_enrol', 'attention_seen', 'deleted_at', 'last_login_at', 'last_seen_at'],
  student_profiles: ['user_id', 'student_code'],
  courses: BASE_LOCK,
  vehicles: BASE_LOCK,
  training_sessions: [...BASE_LOCK, 'student_id', 'student_confirmed_at', 'student_rating', 'student_feedback'],
  cbt_questions: BASE_LOCK,
  cbt_exams: BASE_LOCK,
  certificate_templates: BASE_LOCK,
  enquiries: [...BASE_LOCK, 'student_id', 'ip'],
  external_enrolments: [...BASE_LOCK, 'link_id', 'ip'],
  enrol_links: [...BASE_LOCK, 'uses'],
  notifications: [...BASE_LOCK, 'pushed_at'],
  settings: ['key', 'updated_by', 'updated_at'],
};
const WHY_READONLY = {
  payments: 'Money records. Use the Payments page (confirm, reject, void, Correct amount) so the books and audit trail stay right.',
  charges: 'Money records. Use the student\'s page to add or void charges.',
  expenses: 'Money records. Use the Expenses page.',
  audit_log: 'The audit trail can never be changed.',
  login_events: 'Sign-in history can never be changed.',
  sign_ins: 'Sessions are ended by signing out. To end someone\'s, use "Sign out everywhere" on their page.',
  bank_alerts: 'Bank alerts are evidence of money received.',
  certificates: 'Certificates are issued and approved on the Certificates page.',
  staff_attendance: 'Attendance records are evidence; staff clock in and out themselves.',
  presence_checks: 'Spot-check answers are evidence.',
  cbt_attempts: 'Exam results are evidence.',
  staff_reports: 'Daily reports are kept as the staff member wrote them.',
  student_reviews: 'Reviews are kept as the student wrote them.',
  approvals: 'Approvals are decided on the Approvals page.',
};

const qi = (name) => { if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw bad('Bad name'); return `"${name}"`; };

/** Columns and primary key of every table, read from the database itself (cached for a minute). */
let metaCache = null; let metaAt = 0;
async function meta() {
  if (metaCache && Date.now() - metaAt < 60_000) return metaCache;
  const cols = await db.many(
    `SELECT c.table_name, c.column_name, c.udt_name, c.is_nullable = 'YES' AS nullable
       FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name)
      WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE' ORDER BY c.table_name, c.ordinal_position`);
  const pks = await db.many(
    `SELECT tc.table_name, array_agg(k.column_name::text ORDER BY k.ordinal_position) AS cols
       FROM information_schema.table_constraints tc
       JOIN information_schema.key_column_usage k ON k.constraint_name = tc.constraint_name AND k.table_schema = tc.table_schema
      WHERE tc.table_schema = 'public' AND tc.constraint_type = 'PRIMARY KEY' GROUP BY tc.table_name`);
  const out = {};
  for (const c of cols) (out[c.table_name] = out[c.table_name] || { columns: [], pk: [] }).columns.push({ name: c.column_name, type: c.udt_name, nullable: c.nullable });
  for (const p of pks) if (out[p.table_name]) out[p.table_name].pk = p.cols;
  metaCache = out; metaAt = Date.now();
  return out;
}
async function tableMeta(name) {
  const all = await meta();
  const m = Object.hasOwn(all, name) ? all[name] : null;
  if (!m) throw notFound('Table');
  const lock = EDITABLE[name];
  const pk = m.pk.length === 1 ? m.pk[0] : null;
  const editable = !!lock && !!pk;
  return {
    name, pk, editable, why_readonly: editable ? null : WHY_READONLY[name] || 'System table: kept by the app itself.',
    columns: m.columns.map((c) => ({ ...c, hidden: HIDDEN.has(c.name), locked: !editable || HIDDEN.has(c.name) || c.name === pk || lock.includes(c.name) })),
  };
}

/** Removes secrets from a value going to the browser. */
function scrub(v, depth = 0) {
  if (v == null || depth > 6) return v;
  if (Buffer.isBuffer(v)) return `[file, ${v.length} bytes]`;
  if (Array.isArray(v)) return v.map((x) => scrub(x, depth + 1));
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, SECRET_KEY.test(k) || HIDDEN.has(k) ? '•••• hidden' : scrub(x, depth + 1)]));
  return v;
}
const scrubRow = (r, cols) => Object.fromEntries(cols.map((c) => [c.name, c.hidden ? '•••• hidden' : scrub(r[c.name])]));

// ───── Browse ─────
router.get('/dev/db/tables', h(async (_req, res) => {
  const m = await meta();
  const sizes = await db.many(
    `SELECT relname AS table, n_live_tup::bigint AS rows FROM pg_stat_user_tables WHERE schemaname = 'public'`);
  const rows = Object.fromEntries(sizes.map((s) => [s.table, Number(s.rows)]));
  res.json(Object.keys(m).sort().map((t) => ({ table: t, rows: rows[t] ?? null, editable: !!EDITABLE[t] && m[t].pk.length === 1 })));
}));

router.get('/dev/db/rows/:table', h(async (req, res) => {
  const t = await tableMeta(String(req.params.table));
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
  const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
  const q = str(req.query.q, 'Search', { max: 100 });
  const shown = t.columns.filter((c) => !c.hidden);
  const params = [];
  let where = '';
  if (q) { params.push(`%${q}%`); where = `WHERE concat_ws(' ', ${shown.map((c) => `${qi(c.name)}::text`).join(', ')}) ILIKE $1`; }
  const order = t.pk ? `${qi(t.pk)} DESC` : '1 DESC';
  const sel = t.columns.map((c) => (c.hidden ? `NULL AS ${qi(c.name)}` : c.type === 'bytea' ? `octet_length(${qi(c.name)}) AS ${qi(c.name)}` : qi(c.name))).join(', ');
  const rows = await db.many(`SELECT ${sel} FROM ${qi(t.name)} ${where} ORDER BY ${order} LIMIT ${limit + 1} OFFSET ${offset}`, params);
  const total = (await db.one(`SELECT count(*)::int AS n FROM ${qi(t.name)} ${where}`, params)).n;
  res.json({ ...t, total, offset, limit, more: rows.length > limit,
    rows: rows.slice(0, limit).map((r) => {
      const o = scrubRow(r, t.columns);
      for (const c of t.columns) if (c.type === 'bytea' && r[c.name] != null) o[c.name] = `[file, ${r[c.name]} bytes]`;
      return o;
    }) });
}));

// ───── Edit one record ─────
function readValue(col, v) {
  if (v === null) { if (!col.nullable) throw bad(`${col.name} can't be empty`); return null; }
  if (typeof v !== 'string') v = typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (v.length > 20000) throw bad(`${col.name} is too long`);
  if (col.type === 'jsonb' || col.type === 'json') { try { JSON.parse(v); } catch { throw bad(`${col.name} must be valid JSON`); } }
  if (col.type === 'bool' && !['true', 'false'].includes(v)) throw bad(`${col.name} must be true or false`);
  if (/^(int2|int4|int8|numeric|float4|float8)$/.test(col.type) && !/^-?\d+(\.\d+)?$/.test(v.trim())) throw bad(`${col.name} must be a number`);
  return v;
}

router.put('/dev/db/rows/:table/:key', h(async (req, res) => {
  const t = await tableMeta(String(req.params.table));
  if (!t.editable) throw forbidden(`${t.name} can't be edited here. ${t.why_readonly}`);
  const changes = req.body.changes && typeof req.body.changes === 'object' ? req.body.changes : {};
  const names = Object.keys(changes);
  if (!names.length) throw bad('Nothing to change');
  const cols = names.map((n) => {
    const c = t.columns.find((x) => x.name === n);
    if (!c) throw bad(`No column ${n}`);
    if (c.locked) throw forbidden(`${n} can't be edited here`);
    return c;
  });
  const values = cols.map((c) => readValue(c, changes[c.name]));
  await verifyPin(req, req.body.pin, t.name, String(req.params.key));

  const out = await db.tx(async (c) => {
    const before = await c.one(`SELECT * FROM ${qi(t.name)} WHERE ${qi(t.pk)}::text = $1 FOR UPDATE`, [String(req.params.key)]);
    if (!before) throw notFound('Record');
    if (t.name === 'users') {
      if (['developer', 'ceo'].includes(before.role) && names.includes('status')) throw forbidden('The status of developer and CEO accounts can\'t be changed here');
      if (names.includes('status') && changes.status === 'deleted') throw forbidden('Use Accounts → Delete so the person\'s details are erased properly');
    }
    let after;
    if (t.name === 'settings') {
      if (names.join() !== 'value') throw bad('Only a setting\'s value can be changed');
      await setSetting(before.key, JSON.parse(values[0]), req.user.id, c);
      after = await c.one('SELECT * FROM settings WHERE key = $1', [before.key]);
    } else {
      const sets = cols.map((col, i) => `${qi(col.name)} = $${i + 2}`);
      // A suspended or re-activated account is signed out everywhere.
      if (t.name === 'users' && names.includes('status') && changes.status !== before.status) sets.push('token_version = token_version + 1');
      after = await c.one(`UPDATE ${qi(t.name)} SET ${sets.join(', ')} WHERE ${qi(t.pk)}::text = $1 RETURNING *`, [String(req.params.key), ...values]);
    }
    return { before, after };
  }).catch((e) => { if (e instanceof HttpError) throw e; throw bad(`The database refused the change: ${e.message}`); });

  const pick = (r) => scrub(Object.fromEntries(names.map((n) => [n, r[n]])));
  await audit.log(req, 'dev.record_edited', t.name, String(req.params.key), { before: pick(out.before), after: pick(out.after) });
  await notify({ role: 'ceo' }, { title: 'Developer changed a record', body: `${req.user.full_name} changed ${names.join(', ')} in ${t.name} #${req.params.key} from the developer tools. It's in the audit trail.`, kind: 'alert', link: '#/audit', by: req.user.id });
  res.json({ ok: true, row: scrubRow(out.after, t.columns) });
}));

// ───── Read-only query box ─────
router.post('/dev/db/query', h(async (req, res) => {
  const sql = str(req.body.sql, 'Query', { required: true, max: 8000 }).trim().replace(/;\s*$/, '');
  if (!/^(select|with|table|values)\b/i.test(sql)) throw bad('Only read queries (SELECT or WITH) can run here. Use the table editor or Commands to change data.');
  if (sql.includes(';')) throw bad('Run one query at a time');
  // set_config() could switch back to the app's own database role, and the *_to_xml family runs hidden queries inside a query.
  // U&"..." spells names with codes. Without these the query can't leave the read-only role.
  if (/set_config|(query|cursor|table|schema|database)_to_xml|ts_stat|ts_rewrite|dblink|crosstab|connectby|u&\s*["']/i.test(sql)) throw bad('That function is not allowed in the query box');
  const started = Date.now();
  let r;
  try {
    r = await db.tx(async (c) => {
      await c.query('SET TRANSACTION READ ONLY');
      await c.query(`SET LOCAL statement_timeout = '8s'`);
      await c.query('SET LOCAL ROLE marvel_console');
      const out = await c.query({ text: `SELECT * FROM (\n${sql}\n) AS q LIMIT 501`, queryMode: 'extended' });
      if ((await c.one('SELECT current_user::text AS u')).u !== 'marvel_console') throw new Error('The query left the read-only role, so its result was thrown away');
      return out;
    });
  } catch (e) {
    if (/role "marvel_console" does not exist|permission denied to set role/.test(e.message)) throw bad('The query box is set up on the next deploy (or run Commands → Update database structure).');
    if (/permission denied/.test(e.message)) throw bad(`${e.message}. Secret columns (password and PIN hashes, tokens, push keys, file bytes) can't be read here.`);
    throw bad(e.message);
  }
  await audit.log(req, 'dev.query_run', 'system', null, { sql: sql.slice(0, 1000), rows: r.rows.length });
  const fields = r.fields.map((f) => f.name);
  res.json({ columns: fields, rows: r.rows.slice(0, 500).map((row) => fields.map((f) => (HIDDEN.has(f) ? '•••• hidden' : scrub(row[f])))), truncated: r.rows.length > 500, ms: Date.now() - started });
}));

// ───── Commands ─────
router.get('/dev/tools', h(async (_req, res) => {
  const s = await db.one(
    `SELECT (SELECT count(*)::int FROM rate_limits WHERE reset_at > now()) AS rate_limits,
            (SELECT count(*)::int FROM users WHERE locked_until > now()) AS locked_accounts,
            (SELECT count(*)::int FROM payments WHERE status = 'pending' AND proof_id IS NOT NULL AND (receipt_read IS NULL OR receipt_read = 'unreadable')) AS unread_receipts,
            (SELECT count(*)::int FROM presence_checks WHERE pushed_at IS NULL AND result IS NULL AND due_at <= now() AND due_at > now() - interval '2 hours') AS due_checks`);
  const last = await db.one(`SELECT at, actor_name FROM audit_log WHERE action = 'dev.migrate_run' ORDER BY id DESC LIMIT 1`);
  res.json({ ...s, can_migrate: !!process.env.MIGRATE_DATABASE_URL, last_migrate: last });
}));

const COMMANDS = {
  async migrate(req) {
    if (!process.env.MIGRATE_DATABASE_URL) throw bad('MIGRATE_DATABASE_URL is not set for the running app, so the structure can only be updated by a deploy.');
    await verifyPin(req, req.body.pin, 'system', 'migrate');
    const t = Date.now();
    await require('../migrate').migrate({ quiet: true });
    metaCache = null;
    await notify({ role: 'ceo' }, { title: 'Database structure updated', body: `${req.user.full_name} updated the database structure from the developer tools.`, kind: 'system', by: req.user.id });
    return { audit: 'dev.migrate_run', message: `Database structure is up to date (${((Date.now() - t) / 1000).toFixed(1)} s)` };
  },
  async attendance() {
    const sent = await require('./attendance').tick(true);
    return { audit: 'dev.spot_checks_sent', message: sent ? `${sent} spot check${sent === 1 ? '' : 's'} sent` : 'No spot checks were due' };
  },
  async receipts() {
    const { checkReceipt } = require('./finance');
    const ids = (await db.many(`SELECT id FROM payments WHERE status = 'pending' AND proof_id IS NOT NULL AND (receipt_read IS NULL OR receipt_read = 'unreadable') ORDER BY id LIMIT 8`)).map((r) => r.id);
    for (const pid of ids) await checkReceipt(pid);
    const read = ids.length ? (await db.one(`SELECT count(*)::int AS n FROM payments WHERE id = ANY($1) AND receipt_read IS NOT NULL AND receipt_read <> 'unreadable'`, [ids])).n : 0;
    return { audit: 'dev.receipts_reread', message: ids.length ? `Re-read ${ids.length} receipt${ids.length === 1 ? '' : 's'}: ${read} now readable` : 'No receipts were waiting to be read', details: { payments: ids } };
  },
  async unlock() {
    const rl = (await db.query('DELETE FROM rate_limits')).rowCount;
    const users = (await db.query('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE locked_until IS NOT NULL OR failed_logins > 0')).rowCount;
    return { audit: 'dev.lockouts_cleared', message: `Cleared ${rl} rate limit${rl === 1 ? '' : 's'} and unlocked ${users} account${users === 1 ? '' : 's'}`, details: { rate_limits: rl, users } };
  },
  async testpush(req) {
    await notify({ user: req.user.id }, { title: 'Test notification', body: 'If this reached your phone, push notifications are working.', kind: 'system' });
    return { audit: 'dev.test_notification', message: 'Test notification sent to you' };
  },
};

router.post('/dev/tools/:cmd', h(async (req, res) => {
  const run = Object.prototype.hasOwnProperty.call(COMMANDS, req.params.cmd) && COMMANDS[req.params.cmd];
  if (!run) throw notFound('Command');
  const r = await run(req);
  await audit.log(req, r.audit, 'system', req.params.cmd, r.details || {});
  res.json({ ok: true, message: r.message });
}));

module.exports = { router };
