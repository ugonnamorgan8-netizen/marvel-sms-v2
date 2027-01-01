-- Marvel Driving School Management System — Neon Postgres schema
-- Idempotent: safe to run on every boot (CREATE ... IF NOT EXISTS / OR REPLACE).

CREATE SEQUENCE IF NOT EXISTS student_code_seq START 1;
CREATE SEQUENCE IF NOT EXISTS receipt_no_seq START 1001;
CREATE SEQUENCE IF NOT EXISTS certificate_no_seq START 1;

CREATE TABLE IF NOT EXISTS settings (
  key         text PRIMARY KEY,
  value       jsonb NOT NULL,
  updated_by  int,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS users (
  id                   serial PRIMARY KEY,
  username             text NOT NULL,
  password_hash        text NOT NULL,
  role                 text NOT NULL CHECK (role IN ('developer','ceo','admin','receptionist','instructor','student')),
  full_name            text NOT NULL,
  phone                text,
  email                text,
  status               text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  must_change_password boolean NOT NULL DEFAULT true,
  token_version        int NOT NULL DEFAULT 0,
  failed_logins        int NOT NULL DEFAULT 0,
  locked_until         timestamptz,
  created_by           int REFERENCES users(id),
  created_at           timestamptz NOT NULL DEFAULT now(),
  last_login_at        timestamptz,
  last_seen_at         timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS users_username_uq ON users (lower(username));
CREATE INDEX IF NOT EXISTS users_role_idx ON users (role);

CREATE TABLE IF NOT EXISTS courses (
  id                serial PRIMARY KEY,
  name              text NOT NULL,
  description       text,
  fee               numeric(12,2) NOT NULL CHECK (fee >= 0),
  sessions_required int NOT NULL DEFAULT 20 CHECK (sessions_required > 0),
  duration_days     int NOT NULL DEFAULT 30 CHECK (duration_days > 0),
  active            boolean NOT NULL DEFAULT true,
  created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS vehicles (
  id           serial PRIMARY KEY,
  name         text NOT NULL,
  plate        text,
  transmission text NOT NULL DEFAULT 'manual' CHECK (transmission IN ('manual','automatic')),
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active','maintenance','retired')),
  notes        text,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS student_profiles (
  user_id            int PRIMARY KEY REFERENCES users(id),
  student_code       text NOT NULL UNIQUE,
  certificate_name   text NOT NULL,
  gender             text,
  dob                date,
  address            text,
  next_of_kin        text,
  next_of_kin_phone  text,
  license_class      text,
  dssp_ref           text,
  course_id          int REFERENCES courses(id),
  instructor_id      int REFERENCES users(id),
  start_date         date,
  expected_end_date  date,
  training_status    text NOT NULL DEFAULT 'enrolled'
                     CHECK (training_status IN ('enrolled','in_training','completed','certified','withdrawn')),
  completed_at       timestamptz,
  notes              text
);
CREATE INDEX IF NOT EXISTS sp_instructor_idx ON student_profiles (instructor_id);

CREATE TABLE IF NOT EXISTS uploads (
  id         serial PRIMARY KEY,
  owner_id   int REFERENCES users(id),
  mime       text NOT NULL,
  size       int NOT NULL,
  sha256     text NOT NULL,
  data       bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS uploads_sha_idx ON uploads (sha256);

-- Ledger: what a student owes. Discounts are negative charges and need CEO approval.
CREATE TABLE IF NOT EXISTS charges (
  id          serial PRIMARY KEY,
  student_id  int NOT NULL REFERENCES users(id),
  kind        text NOT NULL CHECK (kind IN ('course','license','permit','test','materials','other','discount')),
  description text NOT NULL,
  amount      numeric(12,2) NOT NULL,
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active','pending_approval','void')),
  created_by  int REFERENCES users(id),
  approved_by int REFERENCES users(id),
  void_reason text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS charges_student_idx ON charges (student_id);

CREATE TABLE IF NOT EXISTS payments (
  id             serial PRIMARY KEY,
  receipt_no     text UNIQUE,
  student_id     int NOT NULL REFERENCES users(id),
  amount         numeric(12,2) NOT NULL CHECK (amount > 0),
  method         text NOT NULL CHECK (method IN ('transfer','pos','cash')),
  paid_on        date NOT NULL,
  payer_name     text,
  bank_reference text,
  purpose        text,
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','rejected','voided')),
  submitted_by   int REFERENCES users(id),
  submitted_via  text NOT NULL CHECK (submitted_via IN ('student','staff')),
  proof_id       int REFERENCES uploads(id),
  flags          text[] NOT NULL DEFAULT '{}',
  confirmed_by   int REFERENCES users(id),
  confirmed_at   timestamptz,
  reconciled_by  int REFERENCES users(id),
  reconciled_at  timestamptz,
  reject_reason  text,
  void_reason    text,
  note           text,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS payments_student_idx ON payments (student_id);
CREATE INDEX IF NOT EXISTS payments_status_idx ON payments (status);
CREATE INDEX IF NOT EXISTS payments_ref_idx ON payments (lower(bank_reference));

CREATE TABLE IF NOT EXISTS expenses (
  id          serial PRIMARY KEY,
  category    text NOT NULL,
  description text NOT NULL,
  amount      numeric(12,2) NOT NULL CHECK (amount > 0),
  spent_on    date NOT NULL,
  vehicle_id  int REFERENCES vehicles(id),
  proof_id    int REFERENCES uploads(id),
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  recorded_by int REFERENCES users(id),
  decided_by  int REFERENCES users(id),
  decided_at  timestamptz,
  decision_note text,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS training_sessions (
  id                      serial PRIMARY KEY,
  student_id              int NOT NULL REFERENCES users(id),
  instructor_id           int REFERENCES users(id),
  vehicle_id              int REFERENCES vehicles(id),
  scheduled_at            timestamptz NOT NULL,
  duration_min            int NOT NULL DEFAULT 60 CHECK (duration_min BETWEEN 15 AND 480),
  topic                   text,
  status                  text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','completed','missed','cancelled')),
  instructor_notes        text,
  skill_rating            int CHECK (skill_rating BETWEEN 1 AND 5),
  completed_at            timestamptz,
  student_confirmed_at    timestamptz,
  student_rating          int CHECK (student_rating BETWEEN 1 AND 5),
  student_feedback        text,
  disputed                boolean NOT NULL DEFAULT false,
  created_by              int REFERENCES users(id),
  created_at              timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ts_student_idx ON training_sessions (student_id);
CREATE INDEX IF NOT EXISTS ts_instructor_idx ON training_sessions (instructor_id, scheduled_at);

CREATE TABLE IF NOT EXISTS cbt_questions (
  id           serial PRIMARY KEY,
  category     text NOT NULL DEFAULT 'General',
  question     text NOT NULL,
  options      jsonb NOT NULL,
  answer_index int NOT NULL CHECK (answer_index BETWEEN 0 AND 5),
  explanation  text,
  active       boolean NOT NULL DEFAULT true,
  created_by   int REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cbt_exams (
  id             serial PRIMARY KEY,
  title          text NOT NULL,
  description    text,
  question_count int NOT NULL DEFAULT 20 CHECK (question_count > 0),
  duration_min   int NOT NULL DEFAULT 20 CHECK (duration_min > 0),
  pass_mark      int NOT NULL DEFAULT 70 CHECK (pass_mark BETWEEN 1 AND 100),
  categories     text[],
  max_attempts   int NOT NULL DEFAULT 3,
  is_final       boolean NOT NULL DEFAULT true,
  active         boolean NOT NULL DEFAULT true,
  created_by     int REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cbt_attempts (
  id           serial PRIMARY KEY,
  exam_id      int NOT NULL REFERENCES cbt_exams(id),
  student_id   int NOT NULL REFERENCES users(id),
  question_ids int[] NOT NULL,
  answers      jsonb NOT NULL DEFAULT '{}',
  started_at   timestamptz NOT NULL DEFAULT now(),
  deadline_at  timestamptz NOT NULL,
  submitted_at timestamptz,
  score        int,
  total        int,
  percent      numeric(5,2),
  passed       boolean
);
CREATE INDEX IF NOT EXISTS attempts_student_idx ON cbt_attempts (student_id);

CREATE TABLE IF NOT EXISTS certificates (
  id                 serial PRIMARY KEY,
  student_id         int NOT NULL UNIQUE REFERENCES users(id),
  certificate_no     text NOT NULL UNIQUE,
  name_on_certificate text NOT NULL,
  status             text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','printed','collected')),
  compiled_by        int REFERENCES users(id),
  approved_by        int REFERENCES users(id),
  approved_at        timestamptz,
  collected_at       timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS notifications (
  id             serial PRIMARY KEY,
  title          text NOT NULL,
  body           text NOT NULL,
  kind           text NOT NULL DEFAULT 'info',
  audience       text NOT NULL CHECK (audience IN ('all','role','user')),
  target_role    text,
  target_user_id int REFERENCES users(id),
  link           text,
  created_by     int REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notif_target_idx ON notifications (audience, target_role, target_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS notification_reads (
  notification_id int NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
  user_id         int NOT NULL REFERENCES users(id),
  read_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (notification_id, user_id)
);

-- Maker–checker: sensitive actions wait here for the CEO.
CREATE TABLE IF NOT EXISTS approvals (
  id            serial PRIMARY KEY,
  type          text NOT NULL,
  ref_id        int,
  summary       text NOT NULL,
  payload       jsonb NOT NULL DEFAULT '{}',
  reason        text,
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  requested_by  int REFERENCES users(id),
  decided_by    int REFERENCES users(id),
  decided_at    timestamptz,
  decision_note text,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- Tamper-evident, append-only audit trail (hash chained).
CREATE TABLE IF NOT EXISTS audit_log (
  id         bigserial PRIMARY KEY,
  at         timestamptz NOT NULL DEFAULT now(),
  actor_id   int,
  actor_role text,
  actor_name text,
  action     text NOT NULL,
  entity     text,
  entity_id  text,
  details    jsonb NOT NULL DEFAULT '{}',
  ip         text,
  user_agent text,
  prev_hash  text NOT NULL,
  hash       text NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_actor_idx ON audit_log (actor_id, at DESC);
CREATE INDEX IF NOT EXISTS audit_entity_idx ON audit_log (entity, entity_id);

CREATE TABLE IF NOT EXISTS login_events (
  id         bigserial PRIMARY KEY,
  user_id    int REFERENCES users(id),
  username   text,
  success    boolean NOT NULL,
  reason     text,
  ip         text,
  user_agent text,
  at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS login_user_idx ON login_events (user_id, at DESC);

CREATE TABLE IF NOT EXISTS daily_activity (
  user_id  int NOT NULL REFERENCES users(id),
  day      date NOT NULL,
  hits     int NOT NULL DEFAULT 1,
  first_at timestamptz NOT NULL DEFAULT now(),
  last_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, day)
);

CREATE TABLE IF NOT EXISTS staff_attendance (
  id        serial PRIMARY KEY,
  user_id   int NOT NULL REFERENCES users(id),
  day       date NOT NULL,
  clock_in  timestamptz NOT NULL DEFAULT now(),
  clock_out timestamptz,
  ip_in     text,
  ip_out    text,
  UNIQUE (user_id, day)
);

CREATE TABLE IF NOT EXISTS error_log (
  id      bigserial PRIMARY KEY,
  at      timestamptz NOT NULL DEFAULT now(),
  method  text,
  path    text,
  message text,
  stack   text,
  user_id int
);

-- ───── v3.1 additions ─────
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_upload_id int REFERENCES uploads(id);
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_preset text;
ALTER TABLE uploads ADD COLUMN IF NOT EXISTS purpose text NOT NULL DEFAULT 'document';
ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS alg text NOT NULL DEFAULT 'sha256';
ALTER TABLE certificates ADD COLUMN IF NOT EXISTS template_id int;
ALTER TABLE certificates ADD COLUMN IF NOT EXISTS course_name text;
ALTER TABLE certificates ADD COLUMN IF NOT EXISTS completed_on date;
ALTER TABLE certificates ADD COLUMN IF NOT EXISTS auto_generated boolean NOT NULL DEFAULT false;
ALTER TABLE certificates ADD COLUMN IF NOT EXISTS verify_code text;
CREATE UNIQUE INDEX IF NOT EXISTS certificates_verify_uq ON certificates (verify_code) WHERE verify_code IS NOT NULL;

-- Exactly-once writes: a replayed/offline request with the same key returns the stored response.
CREATE TABLE IF NOT EXISTS idempotency_keys (
  user_id    int NOT NULL,
  key        text NOT NULL,
  status     int,
  body       jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key)
);

-- Certificate designs. Each save is a new version; issued certificates keep the version they were made with.
CREATE TABLE IF NOT EXISTS certificate_templates (
  id                   serial PRIMARY KEY,
  name                 text NOT NULL,
  background_upload_id int REFERENCES uploads(id),
  signature_upload_id  int REFERENCES uploads(id),
  layout               jsonb NOT NULL,
  active               boolean NOT NULL DEFAULT false,
  created_by           int REFERENCES users(id),
  created_at           timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS cert_tpl_one_active ON certificate_templates (active) WHERE active;

-- Public "apply to enrol" enquiries (no public account creation; staff convert enquiries to students).
CREATE TABLE IF NOT EXISTS enquiries (
  id          serial PRIMARY KEY,
  full_name   text NOT NULL,
  phone       text NOT NULL,
  email       text,
  course_id   int REFERENCES courses(id),
  preferred   text,
  message     text,
  status      text NOT NULL DEFAULT 'new' CHECK (status IN ('new','contacted','converted','closed')),
  handled_by  int REFERENCES users(id),
  student_id  int REFERENCES users(id),
  ip          text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS enquiries_status_idx ON enquiries (status, created_at DESC);

-- ───── v3.2: automatic payment confirmation from the school's own bank alerts ─────
-- Credit alerts (bank SMS / email / statement rows) are matched to students and confirm payments with no manual checking.
CREATE TABLE IF NOT EXISTS bank_alerts (
  id           serial PRIMARY KEY,
  source       text NOT NULL CHECK (source IN ('sms','email','statement','manual')),
  sender       text,
  raw          text NOT NULL,
  fingerprint  text NOT NULL UNIQUE,
  direction    text NOT NULL DEFAULT 'unknown' CHECK (direction IN ('credit','debit','unknown')),
  amount       numeric(12,2),
  narration    text,
  reference    text,
  payer        text,
  account_hint text,
  txn_at       timestamptz,
  student_code text,
  status       text NOT NULL DEFAULT 'unmatched' CHECK (status IN ('matched','unmatched','ignored','duplicate','rejected')),
  payment_id   int REFERENCES payments(id),
  student_id   int REFERENCES users(id),
  note         text,
  handled_by   int REFERENCES users(id),
  ip           text,
  received_at  timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bank_alerts_status_idx ON bank_alerts (status, received_at DESC);
CREATE INDEX IF NOT EXISTS bank_alerts_amount_idx ON bank_alerts (amount) WHERE status = 'unmatched';
-- WhatsApp / SMS delivery queue (one row per recipient per channel). Provider keys are env vars, never stored here.
-- WhatsApp/SMS notifications were retired (v3.4). These objects are kept, unused, so existing data stays intact;
-- the daily job still blanks old message text for privacy.
ALTER TABLE users ADD COLUMN IF NOT EXISTS notify_whatsapp boolean NOT NULL DEFAULT true;
ALTER TABLE users ADD COLUMN IF NOT EXISTS notify_sms boolean NOT NULL DEFAULT true;
CREATE TABLE IF NOT EXISTS outbound_messages (
  id              bigserial PRIMARY KEY,
  notification_id int REFERENCES notifications(id),
  user_id         int REFERENCES users(id),
  channel         text NOT NULL CHECK (channel IN ('sms','whatsapp')),
  to_phone        text NOT NULL,
  kind            text NOT NULL DEFAULT 'info',
  first_name      text,
  title           text NOT NULL,
  body            text NOT NULL,
  link            text,
  status          text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sending','sent','failed','skipped')),
  attempts        int NOT NULL DEFAULT 0,
  provider_ref    text,
  error           text,
  fallback_of     bigint REFERENCES outbound_messages(id),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  sent_at         timestamptz
);
CREATE INDEX IF NOT EXISTS outbound_queue_idx ON outbound_messages (next_attempt_at) WHERE status = 'queued';
CREATE INDEX IF NOT EXISTS outbound_recent_idx ON outbound_messages (created_at DESC);

-- Shared rate-limit counters (used on serverless hosts, where each request may hit a different instance).
CREATE TABLE IF NOT EXISTS rate_limits (
  key      text PRIMARY KEY,
  hits     int NOT NULL,
  reset_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS rate_limits_reset_idx ON rate_limits (reset_at);
-- Statement reconciliation: a statement row that repeats an SMS/email alert points at it, and the alert is marked as seen on the statement.
ALTER TABLE bank_alerts ADD COLUMN IF NOT EXISTS twin_of int REFERENCES bank_alerts(id);
ALTER TABLE bank_alerts ADD COLUMN IF NOT EXISTS statement_seen_at timestamptz;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS confirm_source text;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS bank_alert_id int REFERENCES bank_alerts(id);
CREATE UNIQUE INDEX IF NOT EXISTS payments_bank_alert_uq ON payments (bank_alert_id) WHERE bank_alert_id IS NOT NULL;
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_submitted_via_check;
ALTER TABLE payments ADD CONSTRAINT payments_submitted_via_check CHECK (submitted_via IN ('student','staff','bank'));

-- ───── Database-level guards (hold even if app code is bypassed) ─────
CREATE OR REPLACE FUNCTION forbid_change() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION '% rows cannot be %d', TG_TABLE_NAME, lower(TG_OP); END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_append_only ON audit_log;
CREATE TRIGGER audit_append_only BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION forbid_change();

DROP TRIGGER IF EXISTS payments_no_delete ON payments;
CREATE TRIGGER payments_no_delete BEFORE DELETE ON payments
  FOR EACH ROW EXECUTE FUNCTION forbid_change();

DROP TRIGGER IF EXISTS charges_no_delete ON charges;
CREATE TRIGGER charges_no_delete BEFORE DELETE ON charges
  FOR EACH ROW EXECUTE FUNCTION forbid_change();

DROP TRIGGER IF EXISTS expenses_no_delete ON expenses;
CREATE TRIGGER expenses_no_delete BEFORE DELETE ON expenses
  FOR EACH ROW EXECUTE FUNCTION forbid_change();

CREATE OR REPLACE FUNCTION guard_payment_update() RETURNS trigger AS $$
BEGIN
  IF OLD.status IN ('confirmed','voided','rejected') AND (
       NEW.amount <> OLD.amount OR NEW.student_id <> OLD.student_id OR NEW.method <> OLD.method
       OR NEW.paid_on <> OLD.paid_on OR NEW.receipt_no IS DISTINCT FROM OLD.receipt_no) THEN
    RAISE EXCEPTION 'A % payment cannot be edited', OLD.status;
  END IF;
  IF OLD.status = 'voided' AND NEW.status <> 'voided' THEN
    RAISE EXCEPTION 'A voided payment cannot be restored';
  END IF;
  IF OLD.status = 'confirmed' AND NEW.status NOT IN ('confirmed','voided') THEN
    RAISE EXCEPTION 'A confirmed payment can only be voided';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

-- TRUNCATE bypasses row triggers, so block it with statement triggers too.
CREATE OR REPLACE FUNCTION forbid_truncate() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION '% cannot be truncated', TG_TABLE_NAME; END $$ LANGUAGE plpgsql;
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['audit_log','payments','charges','expenses','certificates','login_events','bank_alerts'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I', t || '_no_truncate', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION forbid_truncate()', t || '_no_truncate', t);
  END LOOP;
END $$;

DROP TRIGGER IF EXISTS certificates_no_delete ON certificates;
CREATE TRIGGER certificates_no_delete BEFORE DELETE ON certificates
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
DROP TRIGGER IF EXISTS bank_alerts_no_delete ON bank_alerts;
CREATE TRIGGER bank_alerts_no_delete BEFORE DELETE ON bank_alerts
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
DROP TRIGGER IF EXISTS login_events_append_only ON login_events;
CREATE TRIGGER login_events_append_only BEFORE UPDATE OR DELETE ON login_events
  FOR EACH ROW EXECUTE FUNCTION forbid_change();

DROP TRIGGER IF EXISTS payments_guard ON payments;
CREATE TRIGGER payments_guard BEFORE UPDATE ON payments
  FOR EACH ROW EXECUTE FUNCTION guard_payment_update();

-- Balance per student = active charges − confirmed payments
CREATE OR REPLACE VIEW student_balances AS
SELECT u.id AS student_id,
       COALESCE((SELECT sum(amount) FROM charges c WHERE c.student_id = u.id AND c.status = 'active'), 0) AS total_charged,
       COALESCE((SELECT sum(amount) FROM payments p WHERE p.student_id = u.id AND p.status = 'confirmed'), 0) AS total_paid,
       COALESCE((SELECT sum(amount) FROM charges c WHERE c.student_id = u.id AND c.status = 'active'), 0)
     - COALESCE((SELECT sum(amount) FROM payments p WHERE p.student_id = u.id AND p.status = 'confirmed'), 0) AS balance
FROM users u WHERE u.role = 'student';

-- ───── Phone push notifications (v3.5) ─────
-- Subscriptions are switched off (revoked_at), never deleted: the app role has no DELETE right here.
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id          serial PRIMARY KEY,
  user_id     int NOT NULL REFERENCES users(id),
  endpoint    text NOT NULL UNIQUE,
  p256dh      text NOT NULL,
  auth        text NOT NULL,
  user_agent  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  last_ok_at  timestamptz,
  revoked_at  timestamptz
);
CREATE INDEX IF NOT EXISTS push_user_idx ON push_subscriptions (user_id) WHERE revoked_at IS NULL;
-- Outbox marker: a notification is pushed once. Older ones count as already handled, so nobody is flooded at launch.
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS pushed_at timestamptz;
UPDATE notifications SET pushed_at = created_at WHERE pushed_at IS NULL AND created_at < now() - interval '1 hour';
CREATE INDEX IF NOT EXISTS notifications_unpushed_idx ON notifications (id) WHERE pushed_at IS NULL;

-- ───── Self-service password reset by email (v3.5) ─────
-- Only a SHA-256 of each link's token is stored; links expire after 30 minutes and work once.
CREATE TABLE IF NOT EXISTS password_resets (
  id          serial PRIMARY KEY,
  user_id     int NOT NULL REFERENCES users(id),
  token_hash  text NOT NULL UNIQUE,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  ip          text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS password_resets_user_idx ON password_resets (user_id, created_at DESC);

-- ───── v3.6: self-registration, transmission, two courses ─────
-- A course either includes both transmissions ('both') or the student picks one ('choose').
ALTER TABLE courses ADD COLUMN IF NOT EXISTS transmission_mode text NOT NULL DEFAULT 'choose';
DO $$ BEGIN
  ALTER TABLE courses ADD CONSTRAINT courses_tmode_chk CHECK (transmission_mode IN ('both','choose'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
ALTER TABLE student_profiles ADD COLUMN IF NOT EXISTS transmission text;
DO $$ BEGIN
  ALTER TABLE student_profiles ADD CONSTRAINT sp_transmission_chk CHECK (transmission IN ('manual','automatic','both'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
-- Applicants fill in the full registration form and choose their own sign-in; staff only assign an instructor and approve.
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS details jsonb;
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS username text;
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS password_hash text;
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS transmission text;
CREATE INDEX IF NOT EXISTS enquiries_username_idx ON enquiries (lower(username)) WHERE status IN ('new','contacted');
-- The school offers exactly two courses. Runs once: older courses are retired (kept for existing students' records).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM courses WHERE name = '1 Month Beginner''s') THEN
    UPDATE courses SET active = false WHERE active;
    INSERT INTO courses (name, description, fee, sessions_required, duration_days, transmission_mode) VALUES
      ('1 Month Beginner''s', 'Full course for new drivers. Includes both automatic and manual transmission.', 90000, 20, 30, 'both'),
      ('2 Weeks Refresher', 'For drivers who need a refresher. Choose automatic or manual transmission.', 50000, 10, 14, 'choose');
  END IF;
END $$;

-- ───── v3.7: details needed to register each student for a driver's licence (required for everyone) ─────
ALTER TABLE student_profiles ADD COLUMN IF NOT EXISTS licence jsonb;
ALTER TABLE student_profiles ADD COLUMN IF NOT EXISTS passport_upload_id int REFERENCES uploads(id);

-- ───── v3.9: enrolment on the FRSC DSSP portal (CEO/admin button) ─────
ALTER TABLE student_profiles ADD COLUMN IF NOT EXISTS dssp_status text;
DO $$ BEGIN
  ALTER TABLE student_profiles ADD CONSTRAINT sp_dssp_status_chk CHECK (dssp_status IN ('enrolling','enrolled','failed'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
ALTER TABLE student_profiles ADD COLUMN IF NOT EXISTS dssp_trainee_id text;
ALTER TABLE student_profiles ADD COLUMN IF NOT EXISTS dssp_enrolled_at timestamptz;
ALTER TABLE student_profiles ADD COLUMN IF NOT EXISTS dssp_enrolled_by int REFERENCES users(id);
ALTER TABLE student_profiles ADD COLUMN IF NOT EXISTS dssp_attempt_at timestamptz;
ALTER TABLE student_profiles ADD COLUMN IF NOT EXISTS dssp_error text;

-- ───── v3.10: account deletion by the developer, confirmed with a 4-digit delete PIN ─────
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_status_check;
ALTER TABLE users ADD CONSTRAINT users_status_check CHECK (status IN ('active','suspended','deleted'));
ALTER TABLE users ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE users ADD COLUMN IF NOT EXISTS delete_pin_hash text;
ALTER TABLE users ADD COLUMN IF NOT EXISTS delete_pin_fails int NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS delete_pin_locked_until timestamptz;

-- Full removal of an account that never left a record that must be kept (payments, charges, certificates,
-- lessons, exams, sign-in history…). Runs with the owner's rights so the app role itself still has no DELETE.
-- Any kept record makes it fail (foreign key or anti-fraud trigger), and the app then erases the person instead.
CREATE OR REPLACE FUNCTION marvel_remove_account(uid int) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM users WHERE id = uid AND role IN ('developer','ceo')) THEN
    RAISE EXCEPTION 'protected account';
  END IF;
  DELETE FROM notification_reads WHERE user_id = uid OR notification_id IN (SELECT id FROM notifications WHERE target_user_id = uid);
  DELETE FROM notifications WHERE target_user_id = uid;
  UPDATE notifications SET created_by = NULL WHERE created_by = uid;
  DELETE FROM daily_activity WHERE user_id = uid;
  DELETE FROM push_subscriptions WHERE user_id = uid;
  DELETE FROM assistant_chats WHERE user_id = uid;
  DELETE FROM assistant_usage WHERE user_id = uid;
  DELETE FROM assistant_memory WHERE user_id = uid;
  DELETE FROM password_resets WHERE user_id = uid;
  DELETE FROM outbound_messages WHERE user_id = uid;
  UPDATE enquiries SET handled_by = NULL WHERE handled_by = uid;
  DELETE FROM enquiries WHERE student_id = uid;
  UPDATE student_profiles SET passport_upload_id = NULL WHERE user_id = uid;
  UPDATE users SET avatar_upload_id = NULL WHERE id = uid;
  DELETE FROM student_profiles WHERE user_id = uid;
  DELETE FROM uploads WHERE owner_id = uid;
  DELETE FROM users WHERE id = uid;
END $$;
REVOKE ALL ON FUNCTION marvel_remove_account(int) FROM PUBLIC;

-- ───── v3.13: shareable external DSSP enrolment links; location-checked attendance with spot checks ─────
ALTER TABLE users ADD COLUMN IF NOT EXISTS can_share_enrol boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS enrol_links (
  id          serial PRIMARY KEY,
  token       text NOT NULL UNIQUE,
  label       text,
  created_by  int NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz,
  max_uses    int,
  uses        int NOT NULL DEFAULT 0,
  revoked_at  timestamptz,
  revoked_by  int REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS external_enrolments (
  id                 serial PRIMARY KEY,
  link_id            int REFERENCES enrol_links(id),
  full_name          text NOT NULL,
  phone              text NOT NULL,
  email              text NOT NULL,
  details            jsonb NOT NULL,
  course_id          text,
  course_label       text,
  licence_type_id    text,
  licence_type_label text,
  status             text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','enrolling','enrolled','failed')),
  dssp_trainee_id    text,
  dssp_error         text,
  already_on_portal  boolean,
  attempt_at         timestamptz,
  enrolled_at        timestamptz,
  ip                 text,
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS external_enrolments_created_idx ON external_enrolments (created_at DESC);

ALTER TABLE staff_attendance ADD COLUMN IF NOT EXISTS in_lat double precision;
ALTER TABLE staff_attendance ADD COLUMN IF NOT EXISTS in_lng double precision;
ALTER TABLE staff_attendance ADD COLUMN IF NOT EXISTS in_accuracy real;
ALTER TABLE staff_attendance ADD COLUMN IF NOT EXISTS in_distance_m int;
ALTER TABLE staff_attendance ADD COLUMN IF NOT EXISTS in_office_net boolean;
ALTER TABLE staff_attendance ADD COLUMN IF NOT EXISTS out_lat double precision;
ALTER TABLE staff_attendance ADD COLUMN IF NOT EXISTS out_lng double precision;
ALTER TABLE staff_attendance ADD COLUMN IF NOT EXISTS out_accuracy real;
ALTER TABLE staff_attendance ADD COLUMN IF NOT EXISTS out_distance_m int;
ALTER TABLE staff_attendance ADD COLUMN IF NOT EXISTS out_office_net boolean;
ALTER TABLE staff_attendance ADD COLUMN IF NOT EXISTS auto_closed boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS presence_checks (
  id             bigserial PRIMARY KEY,
  user_id        int NOT NULL REFERENCES users(id),
  attendance_id  int NOT NULL REFERENCES staff_attendance(id),
  due_at         timestamptz NOT NULL,
  pushed_at      timestamptz,
  responded_at   timestamptz,
  lat            double precision,
  lng            double precision,
  accuracy       real,
  distance_m     int,
  office_net     boolean,
  result         text CHECK (result IN ('on_site','off_site','cancelled')),
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS presence_checks_due_idx ON presence_checks (due_at) WHERE pushed_at IS NULL;
CREATE INDEX IF NOT EXISTS presence_checks_att_idx ON presence_checks (attendance_id);

-- ───── v3.14: discounts given by the CEO or staff the CEO allows, recorded against the chosen package ─────
ALTER TABLE users ADD COLUMN IF NOT EXISTS can_give_discount boolean NOT NULL DEFAULT false;
ALTER TABLE charges ADD COLUMN IF NOT EXISTS applies_to text;
ALTER TABLE charges DROP CONSTRAINT IF EXISTS charges_applies_to_check;
ALTER TABLE charges ADD CONSTRAINT charges_applies_to_check CHECK (applies_to IS NULL OR applies_to IN ('training','license'));

-- ───── v3.15: test accounts, receipt check, part payments ─────
-- Test accounts (for seeing what each dashboard looks like) never count in totals, reports or Oversight.
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_test boolean NOT NULL DEFAULT false;
-- What the student typed, what the receipt shows, and how the receipt was read.
ALTER TABLE payments ADD COLUMN IF NOT EXISTS claimed_amount numeric(12,2);
ALTER TABLE payments ADD COLUMN IF NOT EXISTS receipt_amount numeric(12,2);
ALTER TABLE payments ADD COLUMN IF NOT EXISTS receipt_read text;
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_receipt_read_check;
ALTER TABLE payments ADD CONSTRAINT payments_receipt_read_check CHECK (receipt_read IS NULL OR receipt_read IN ('labelled','headline','only','unreadable','not_image'));
-- 'full' or 'part' (instalment). Set from the student's choice, corrected when the amount is less than what was due.
ALTER TABLE payments ADD COLUMN IF NOT EXISTS payment_type text;
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_payment_type_check;
ALTER TABLE payments ADD CONSTRAINT payments_payment_type_check CHECK (payment_type IS NULL OR payment_type IN ('full','part'));
-- A CEO amount correction voids the old receipt and issues a new one that points back to it.
ALTER TABLE payments ADD COLUMN IF NOT EXISTS corrects_payment_id int REFERENCES payments(id);

CREATE OR REPLACE VIEW real_payments AS SELECT p.* FROM payments p JOIN users u ON u.id = p.student_id WHERE NOT u.is_test;
CREATE OR REPLACE VIEW real_charges AS SELECT c.* FROM charges c JOIN users u ON u.id = c.student_id WHERE NOT u.is_test;
CREATE OR REPLACE VIEW real_expenses AS SELECT e.* FROM expenses e JOIN users u ON u.id = e.recorded_by WHERE NOT u.is_test;
CREATE OR REPLACE VIEW real_balances AS SELECT b.* FROM student_balances b JOIN users u ON u.id = b.student_id WHERE NOT u.is_test;

-- ───── v3.16: lesson plan ─────
-- Which lesson of the school's plan (Settings → Lesson plan) a lesson covers. The title is copied in,
-- so past lessons keep their topic even if the CEO edits the plan later.
ALTER TABLE training_sessions ADD COLUMN IF NOT EXISTS plan_no int;
ALTER TABLE training_sessions ADD COLUMN IF NOT EXISTS plan_title text;
ALTER TABLE training_sessions DROP CONSTRAINT IF EXISTS training_sessions_plan_no_check;
ALTER TABLE training_sessions ADD CONSTRAINT training_sessions_plan_no_check CHECK (plan_no IS NULL OR plan_no BETWEEN 1 AND 60);

-- v3.17: the CEO can let other staff edit the lesson plan.
ALTER TABLE users ADD COLUMN IF NOT EXISTS can_edit_plan boolean NOT NULL DEFAULT false;

-- v3.18: the in-app assistant. Each person's conversations are kept exactly as the model returned them
-- (append-only), with any actions waiting for the person's "Do it" in pending.
CREATE TABLE IF NOT EXISTS assistant_chats (
  id          serial PRIMARY KEY,
  user_id     int NOT NULL REFERENCES users(id),
  messages    jsonb NOT NULL DEFAULT '[]',
  pending     jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS assistant_chats_user ON assistant_chats (user_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS assistant_usage (
  user_id       int NOT NULL REFERENCES users(id),
  day           date NOT NULL,
  messages      int NOT NULL DEFAULT 0,
  model_calls   int NOT NULL DEFAULT 0,
  input_tokens  bigint NOT NULL DEFAULT 0,
  cached_tokens bigint NOT NULL DEFAULT 0,
  output_tokens bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);

-- v3.18: the built-in assistant (used when there is no Claude key) and what it learns from each person.
-- A conversation stays with the engine it started on. Memory is private to the person: wording → request.
ALTER TABLE assistant_chats ADD COLUMN IF NOT EXISTS engine text NOT NULL DEFAULT 'claude';
CREATE TABLE IF NOT EXISTS assistant_memory (
  user_id    int NOT NULL REFERENCES users(id),
  phrase     text NOT NULL,
  intent     text NOT NULL,
  uses       int NOT NULL DEFAULT 1,
  taught     boolean NOT NULL DEFAULT false, -- true: the person tapped an option to say what they meant
  last_used  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, phrase)
);
ALTER TABLE assistant_memory ADD COLUMN IF NOT EXISTS taught boolean NOT NULL DEFAULT false;

-- ───── v3.22: staff daily reports and student reviews ─────
-- One report per staff member per day; they can correct it until the end of the next day.
CREATE TABLE IF NOT EXISTS staff_reports (
  id            serial PRIMARY KEY,
  user_id       int NOT NULL REFERENCES users(id),
  day           date NOT NULL,
  mood          int NOT NULL CHECK (mood BETWEEN 1 AND 5),
  achievements  text NOT NULL,
  challenges    text,
  plans         text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, day)
);
CREATE INDEX IF NOT EXISTS staff_reports_day_idx ON staff_reports (day DESC);
CREATE TABLE IF NOT EXISTS student_reviews (
  id             serial PRIMARY KEY,
  student_id     int NOT NULL REFERENCES users(id),
  about          text NOT NULL CHECK (about IN ('school','instructor','lessons','vehicle','office','app')),
  instructor_id  int REFERENCES users(id), -- the student's instructor at the time, when the review is about them
  rating         int NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment        text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS student_reviews_student_idx ON student_reviews (student_id, id DESC);

-- v3.23: which approvals, flagged payments and disputed lessons the CEO has already opened from the Home page alert.
ALTER TABLE users ADD COLUMN IF NOT EXISTS attention_seen jsonb NOT NULL DEFAULT '{}';

-- v3.26: one row per sign-in. The session cookie carries the row's id, so signing out ends every copy of that cookie.
CREATE TABLE IF NOT EXISTS sign_ins (
  id          uuid PRIMARY KEY,
  user_id     int NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  ended_at    timestamptz
);
CREATE INDEX IF NOT EXISTS sign_ins_user_idx ON sign_ins (user_id);
CREATE INDEX IF NOT EXISTS sign_ins_created_idx ON sign_ins (created_at);

-- v3.30: only the CEO confirms payments, plus any admin or receptionist the CEO chooses (Staff page).
ALTER TABLE users ADD COLUMN IF NOT EXISTS can_confirm_payments boolean NOT NULL DEFAULT false;
