// Applies schema.sql (idempotent) and creates the first developer + CEO accounts.
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const { Pool } = require('pg');
const db = require('./db');

const roleOf = (url) => decodeURIComponent(new URL(url).username);

/**
 * Least privilege: when MIGRATE_DATABASE_URL (the owner) is set, schema changes run as the owner and the
 * app's own role (DATABASE_URL) gets only SELECT/INSERT/UPDATE — no DELETE, TRUNCATE, ALTER or DROP.
 * Even a full SQL-injection could then not remove records or disable the anti-fraud triggers.
 */
function grantsSql(app) {
  if (!/^[a-z_][a-z0-9_]*$/i.test(app)) throw new Error('Unexpected app role name');
  const r = `"${app}"`;
  return `
    REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${r};
    REVOKE CREATE ON SCHEMA public FROM ${r};
    REVOKE CREATE ON SCHEMA public FROM PUBLIC;
    GRANT USAGE ON SCHEMA public TO ${r};
    GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO ${r};
    REVOKE UPDATE ON audit_log, login_events FROM ${r};
    GRANT DELETE ON idempotency_keys, rate_limits TO ${r};
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${r};
    GRANT EXECUTE ON FUNCTION marvel_remove_account(int) TO ${r};`;
}

async function migrate({ quiet = false } = {}) {
  const sql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  const ownerUrl = process.env.MIGRATE_DATABASE_URL;
  if (ownerUrl) {
    const owner = new Pool({ connectionString: ownerUrl, ssl: { rejectUnauthorized: true }, max: 1, connectionTimeoutMillis: 15_000 });
    owner.on('error', (e) => console.error('[migrate] idle client error', e.message));
    try {
      await owner.query(sql);
      const app = roleOf(process.env.DATABASE_URL);
      if (app !== roleOf(ownerUrl)) {
        await owner.query(grantsSql(app));
        if (!quiet) console.log(`[migrate] least-privilege grants applied to role "${app}"`);
      }
    } finally {
      await owner.end();
    }
  } else {
    await db.query(sql);
  }

  const boot = [
    ['developer', process.env.BOOTSTRAP_DEV_USERNAME, process.env.BOOTSTRAP_DEV_PASSWORD, 'System Developer'],
    ['ceo', process.env.BOOTSTRAP_CEO_USERNAME, process.env.BOOTSTRAP_CEO_PASSWORD, 'Chief Executive'],
  ];
  for (const [role, username, password, name] of boot) {
    if (!username || !password) continue;
    const exists = await db.one('SELECT 1 FROM users WHERE role = $1 LIMIT 1', [role]);
    if (exists) continue;
    await db.query(
      `INSERT INTO users (username, password_hash, role, full_name, must_change_password) VALUES ($1,$2,$3,$4,true)`,
      [username.toLowerCase(), await bcrypt.hash(password, 11), role, name]
    );
    if (!quiet) console.log(`[migrate] created ${role} account "${username}" (must change password at first sign-in)`);
  }

  const courses = await db.one('SELECT count(*) AS n FROM courses');
  if (courses.n === 0) {
    await db.query(
      `INSERT INTO courses (name, description, fee, sessions_required, duration_days) VALUES
       ('Standard Driving Course', 'Manual transmission, beginner to road-ready', 120000, 20, 30),
       ('Express Course', 'Intensive, for learners with some experience', 80000, 10, 14),
       ('Refresher Course', 'For licensed drivers rebuilding confidence', 50000, 6, 14)`
    );
  }
  if (!quiet) console.log('[migrate] schema up to date');
}

if (require.main === module) {
  require('dotenv').config();
  migrate().then(() => db.pool.end()).catch((e) => {
    console.error(e);
    process.exit(1);
  });
}

module.exports = { migrate };
