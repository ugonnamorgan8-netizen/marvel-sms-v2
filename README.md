# Marvel SMS — Driving School Management System

An installable web app (PWA) for running Marvel Driving School: students, lessons, payments, CBT exams, certificates, staff and reports. Each role gets its own dashboard, and the system includes built-in controls against staff fraud.

**Stack:** Node.js 20+ · Express 5 · Neon Postgres · plain ES modules (no build step) · server-side PDFs (pdfkit)

---

## Quick start (local)

```bash
npm install
npm run dev          # http://localhost:3000  (auto-restarts on server changes)
```

`.env` (copy from `.env.example`) needs:

| Variable | What it is |
|---|---|
| `DATABASE_URL` | Neon **pooled** connection string for the least-privilege role `marvel_app`. Use the `dev` branch locally and the `main` branch in production. |
| `MIGRATE_DATABASE_URL` | The **owner** connection string (`marvel_owner`). Used only at startup to migrate the schema and grant `marvel_app` its rights. If you leave it empty, everything runs as one role, which works but loses the database-level lockdown. |
| `JWT_SECRET` | Long random string: `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"` |
| `AUDIT_SECRET` | Long random string that seals the audit trail with HMAC. Set it once and never change it. |
| `PUBLIC_URL` | The site address printed in certificate QR codes, e.g. `https://marvel-sms.onrender.com`. |
| `BOOTSTRAP_DEV_*`, `BOOTSTRAP_CEO_*` | The first developer and CEO accounts. They are created once, on the first boot against an empty database, and must change their password at first sign-in. |

The schema migrates itself on every boot (it's idempotent). It lives in `server/schema.sql`.

### Neon setup

* Project **marvel-sms** (aws-eu-central-1, Postgres 17, 0.25 CU, scale-to-zero).
* Branch **`main`** is production. Keep it clean.
* Branch **`dev`** is for local development and testing. It's a copy you can reset from `main` at any time in the Neon console.

**Free-tier fit:** 0.5 GB storage and 100 compute-hours per month. The app is built to stay inside that:

* Receipt images are compressed in the browser before upload (about 150 KB each).
* Notification polling only runs while a tab is visible, every 2 minutes.
* Daily jobs run lazily instead of on a constant timer.

50 students with daily activity uses a few MB per month. Storage use is shown on the developer dashboard.

### Least-privilege database role (do this once per branch)

The app connects as `marvel_app`, which can only `SELECT`/`INSERT`/`UPDATE`. It has no `DELETE`, `TRUNCATE`, `ALTER` or `DROP`, can't disable triggers, and can't edit the audit log. Even a full SQL-injection could not erase records or switch off the anti-fraud guards. The `dev` branch is already set up. For **main**, run this once in the Neon SQL editor (branch `main`, database `marvel`) with a strong password:

```sql
CREATE ROLE marvel_app LOGIN PASSWORD 'a-long-random-password';
```

Then set `DATABASE_URL` to `marvel_app` and `MIGRATE_DATABASE_URL` to `marvel_owner`. The grants are applied automatically on every boot.

## Deploy (Vercel) — recommended

The app runs as one serverless function (`api/index.js`) behind Vercel's CDN, which serves `public/`. It is configured in `vercel.json`.

1. Push to GitHub. In Vercel, choose **Add New → Project**, import the repo, and leave the framework as **Other**. The build and output settings come from `vercel.json`.
2. **Environment variables** (Settings → Environment Variables):

   | Variable | Production | Preview |
   |---|---|---|
   | `DATABASE_URL` | Neon **main**, `marvel_app` role, pooled | Neon **dev**, `marvel_app` role |
   | `MIGRATE_DATABASE_URL` | Neon **main**, owner role | Neon **dev**, owner role |
   | `JWT_SECRET`, `AUDIT_SECRET` | long random strings (**never change `AUDIT_SECRET`** once set) | different random strings |
   | `CRON_SECRET` | long random string (Vercel sends it to the daily job) | — |
   | `PUBLIC_URL` | e.g. `https://marvel-sms.vercel.app` | — |
   | `NODE_ENV` | `production` | `production` |
   | `TRUST_PROXY` | `1` | `1` |
   | `BOOTSTRAP_DEV_*`, `BOOTSTRAP_CEO_*` | first-run accounts | — |
   | `TERMII_API_KEY`, `TERMII_SENDER_ID` | SMS (optional, see below) | — |
   | `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` | WhatsApp (optional, see below) | — |

   Scoping matters: the build runs the database migration, so a preview deployment must never get the production URLs.
3. Deploy. The build runs `npm run vercel-build`, which migrates the schema and applies the least-privilege grants. Functions run in **Frankfurt (`fra1`)**, next to Neon, so each query takes about 1–2 ms.
4. The daily jobs (reminders, missed lessons, bank-feed health) run from a Vercel Cron at 06:00 Lagos time.

How it differs from a normal server:

* Rate limits are kept in Postgres (`rate_limits` table), so they hold across every serverless instance.
* Uploads are stored in Postgres, so there is no disk to lose.
* There is a 4.5 MB request limit; uploads are capped at 3 MB.

**Plan:** Vercel's free *Hobby* plan is for non-commercial use only. A business needs **Pro** (about $20/month per member).

## Deploy (Render) — alternative

The same code also runs as a normal server: `npm start` → `server/index.js`.


1. Push to GitHub. In Render, choose **New → Blueprint** and select the repo. It reads `render.yaml`.
2. Set `DATABASE_URL` (marvel_app) and `MIGRATE_DATABASE_URL` (owner) to the Neon **main** branch pooled URLs. Then set `PUBLIC_URL` and the two bootstrap passwords. `JWT_SECRET` and `AUDIT_SECRET` are generated automatically.
3. Keep the region at **Frankfurt**, the same region as Neon, so every query takes about 1 ms.
4. The `starter` plan ($7/mo) is recommended. The free plan works, but it sleeps after 15 minutes idle, so the first visit takes about 50 s to load.

**Install as an app:** open the site in Chrome, then open the three-dot menu and choose **Install app**. On iPhone, tap Share, then **Add to Home Screen**.

---

## Roles

| Role | Dashboard & powers |
|---|---|
| **CEO / Supervisor** | Revenue, outstanding fees, bank reconciliation, approvals, the **Oversight** console, staff activity, every report, and business settings (fees, bank account, controls). |
| **Admin** | Day-to-day operations: students, lessons, payments, CBT, certificate approval, and staff (receptionists and instructors). Can't approve their own sensitive actions. |
| **Receptionist** | Register students, record and confirm payments, schedule lessons, approve certificates, record expenses, and print the day-close report. Clocks in and out. |
| **Instructor (driver)** | Today's lessons, their assigned students with progress, lesson completion notes and ratings, CBT question bank. Clocks in and out. |
| **Student** | Progress ring and countdown, next lesson, balance, the school bank account with "I've paid" upload, receipts, CBT exams, and certificate status. |
| **Developer** | System health, Neon storage, error log, sign-in log, maintenance mode, backups, and audit-trail verification. Has **no** financial powers, and all developer actions show up in the CEO's audit trail. |

Nobody can sign up publicly. The office creates accounts and hands out one-time temporary passwords. New students can **Apply to enrol** from the sign-in page. Applications land in **Enquiries**, where the office calls the applicant back and registers them in one tap. Bots are filtered by a honeypot, a timing check, rate limits and per-phone de-duplication.

## Certificates

* **Automatic, nothing to type:** when a student finishes training (verified lessons done, final CBT passed, zero balance), their certificate is prepared straight away. It uses the **name on certificate from registration** and the **date they finished**. Generation triggers on the last lesson confirmation, the CBT pass, the payment that clears the balance, an approved discount, or the office marking training complete. A daily check catches anyone missed.
* **Locked until approved:** the student sees that their certificate is ready but can't view or download it until the CEO, an admin, a receptionist or the developer approves it (**Certificates → Awaiting approval**, also prompted on their dashboards). Approvers are notified the moment a certificate is ready. While it waits, correcting the student's certificate name on their profile updates it; after approval the name is locked. Someone who compiled a certificate by hand can't approve it themselves (except the CEO). The CEO can skip approval with **Settings → Controls → Issue certificates automatically**.
* **Your own design:** the CEO or the developer opens **Certificates → Design** and uploads the artwork as the background (A4, about 2480×1754 px). They upload a signature image if wanted, then drag the name, number, dates, QR code and signature into place. Fonts available are Great Vibes, Pinyon Script, Allura, Cinzel, Playfair SC, Helvetica and Times. **Preview PDF** shows the exact output.
* **Versioned:** every save is a new version. Issued certificates keep the version they were made with. Design changes are audit-logged, and the CEO is alerted if the developer changes one.
* **Verifiable:** every certificate has a QR code linking to `/verify/<code>`. Anyone (an employer, the FRSC) can confirm it is genuine. The page shows only the name, course, number and date.

## Offline and slow networks (2G)

* **Opens instantly:** the app shell, your last session and the code for your pages are cached on the device. Pages you've seen open without a connection.
* **Works offline:** entries made offline go to an on-device outbox and sync automatically when you reconnect. This covers registering students, recording or submitting payments (with the receipt photo), scheduling lessons, completing and confirming lessons, expenses, CBT answers and messages. A "*n* to sync" pill shows what's waiting. Every write carries an idempotency key, so a retried or replayed request can never be recorded twice. The audit log notes when an entry was originally made offline.
* **Light:** no web fonts in the app, official Lucide SVG icons in about 20 KB of JS, gzip, 30-second in-memory caching for instant back-navigation, a 6 KB logo, client-side image compression, request timeouts with automatic retry, and a top progress bar instead of blank screens.

## Payments (no third-party gateway)

1. The student sees the school's bank account (set by the CEO) with their **Student ID as the narration**.
2. The student transfers. With the bank feed on (below), that's all: it is confirmed automatically. Otherwise they tap **"I've made a payment"** and upload the receipt, and the payment is **pending**.
3. A staff member checks the bank alert and confirms it. This assigns a sequential, permanent receipt number (`MR-001001`…) and the student can download a PDF receipt.
4. The CEO **reconciles**: ticks confirmed payments off against the real bank statement. Anything that can't be found in the bank is a red flag.

The office can also record walk-in POS, transfer or cash payments. These go through the same confirmation step.

### Automatic confirmation from bank alerts (Settings → Bank feed)

The school's bank already sends a credit alert (SMS and/or email) for every transfer. Forward those alerts to the app, and payments are confirmed without anyone checking the bank. There is no payment company and no fee.

1. **Create the feed key** (CEO). It is shown once and stored only as a hash.
2. **Forward the alerts.** Use either option, or both: the same transfer arriving twice is counted once.
   * **Office Android phone:** an SMS-to-webhook forwarder app sends bank SMS to `POST /api/bank-feed/ingest` with the header `Authorization: Bearer <key>`, or `?token=<key>` in the URL.
   * **School Gmail:** paste the Google Apps Script shown in Settings into script.google.com and run `setup()` once. It forwards new bank emails every minute, free, even when every computer is off.
3. **Switch it on.** Each credit is parsed, then:
   * **Student ID in the narration** (`MDS26-0003`): the payment is confirmed instantly, with a receipt and a notification to the student.
   * **No ID:** it is matched by amount and payer name to a transfer the student reported, or it waits until the student reports it.
   * **Still unknown:** it goes to **Payments → Bank feed** for the office to assign or ignore. The CEO is told about every manual action.

Safety checks:

* Debits are ignored.
* Alerts for any other account number are rejected, and the CEO is alerted.
* An optional sender allow-list limits which senders are accepted.
* Alerts can't be deleted.
* **Statement import:** importing the monthly bank statement (CSV) reconciles everything. Any auto-confirmed payment that is *not* on the statement is flagged `not_on_statement` and sent to the CEO, so a forged alert cannot go unnoticed.
* If no alert arrives for 3 days, the CEO and developer are warned that the forwarder may be down.

Supported alert formats: GTBank, Zenith, Access, UBA and First Bank SMS styles, plus HTML alert emails. Others can be checked with **Test with a real alert**.

## WhatsApp and SMS notifications (Settings → WhatsApp & SMS)

Every in-app notification (payment confirmed, lesson booked or tomorrow, missed lesson, exam result, certificate ready, balance reminder, fraud alerts, announcements) can also go to the person's phone.

* **Delivery:** WhatsApp first; if the number isn't on WhatsApp, the same message goes out by SMS automatically. You can also choose both channels, WhatsApp only, or SMS only.
* **Control:** the CEO (and developer) choose which kinds of message go out, set a **daily limit** as a cost ceiling (the CEO is alerted when it is reached), and set **quiet hours** during which only urgent alerts are sent; everything else waits until morning.
* **Per person:** each user can turn WhatsApp or SMS off under Profile. People without a phone number only get in-app notifications. Phone numbers are validated (080…, +234…, or any international `+` number).
* **Reliable:** messages wait in a queue (`outbound_messages`) and are retried up to 3 times with back-off. They are sent right after the request that created them, by a 1-minute sweep on a normal server, and by the daily cron on Vercel. The send log shows each message's status but only the last 4 digits of the number, and message text is cleared after 90 days.
* **Off by default.** Nothing is sent until a provider is connected and the switch is turned on.

Providers (keys go in environment variables only, never in the database):

| Channel | Provider | Variables | Notes |
|---|---|---|---|
| SMS | [Termii](https://termii.com) | `TERMII_API_KEY`, `TERMII_SENDER_ID`, optional `TERMII_CHANNEL` (`dnd` default, or `generic`) | Needs an approved sender ID; the DND route reaches numbers on Do-Not-Disturb. |
| WhatsApp | Meta WhatsApp Cloud API | `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, optional `WHATSAPP_TEMPLATE` (`school_update`), `WHATSAPP_TEMPLATE_LANG` (`en`) | Create a **Utility** template named `school_update` with the body `Hello {{1}}, {{2}}`. Use a permanent system-user token. |

The setup steps are also shown in the app under Settings → WhatsApp & SMS, with a **Send test** button.

## Anti-fraud controls

| Risk | Control |
|---|---|
| Staff pocketing fees | Students only ever see the company account. Every recorded payment notifies the student at once. Receipts are only valid if their number exists in the system. |
| Fake confirmations | **Segregation of duties:** whoever recorded a payment can't confirm it (except the CEO). Payments over the "large payment" limit need the CEO. |
| Recycled receipts | The SHA-256 of every uploaded receipt and every bank reference is checked. Reuse gets the `duplicate_proof` or `duplicate_reference` flag. |
| Cash / backdating / overpaying | Automatic flags: `cash`, `no_proof`, `backdated`, `future_date`, `overpayment`, `after_hours`, `large`. |
| Unauthorised discounts or write-offs | Discounts, removed charges and voided receipts go into the CEO **Approvals** queue (maker–checker). |
| Fee manipulation | Course fees and the price list are CEO-only. The course fee is billed automatically when a student enrols. |
| Bank-account swap | Changing the bank details alerts the CEO and admins and is permanently logged with before/after values. |
| Fake lessons | A lesson only counts once **both** the instructor completes it **and** the student confirms it happened. Students can dispute a lesson, which alerts the CEO. |
| Deleting evidence | Payments, charges and expenses **cannot be deleted** (database triggers). Confirmed payments can't be edited, only voided with a reason. |
| Covering tracks | Every action goes into an **append-only, hash-chained audit log** (DB trigger blocks UPDATE/DELETE). **Verify integrity** recomputes the chain and finds any row edited directly in the database. |
| Off-hours activity | Staff actions outside working hours are listed in Oversight. Sign-ins, IPs and devices are recorded. Accounts lock after 5 failed attempts. |
| Staff attendance | Clock in/out with IP. Forgotten clock-outs are closed automatically. |
| Data theft | Backups exclude password hashes, and the CEO is told whenever anyone other than the CEO downloads one. |
| Brute force | Login rate limit (30 per 15 min per IP) plus a lockout after 5 wrong passwords, which also alerts the CEO. Responses take the same time whether or not the username exists. |

## Security

* **Sessions:** an httpOnly, SameSite cookie (`__Host-` prefixed in production) holding a JWT pinned to HS256 with issuer and audience. "Sign out everywhere" revokes every token, and so does a password change.
* **Requests:** CSRF is blocked because every write needs the app's own header. There's a global API rate limit plus stricter limits on login, uploads, verification and enquiries.
* **Headers:** strict CSP (no inline scripts), HSTS, Permissions-Policy, nosniff, frame-ancestors, and `no-store` on API responses.
* **Uploads:** the real file type is checked from its bytes, so a disguised HTML file, SVG or executable is rejected. Files are served with `CSP: sandbox` and `nosniff`. There's a per-user daily quota, and photos and certificate artwork have their own access rules.
* **Database:** least-privilege app role, append-only audit log and sign-in log, no-delete and no-truncate triggers on money and certificate tables, and an HMAC-sealed audit chain.
* **Tested:** a hostile test suite covers SQL injection, stored XSS, IDOR, privilege escalation, mass assignment, CSRF, JWT forgery (alg=none, guessed secret, edited payload, revoked token), disguised uploads, path traversal, oversized bodies, answer-key leaks, idempotency, bot enquiries, audit-chain integrity, lockout and rate limiting. Result: 70/70 checks pass. `npm audit` reports 0 vulnerabilities.

## Features vs. the brief

* ✅ Student registration & management (admin-controlled, no public signup)
* ✅ Admin dashboards and activity/audit logs
* ✅ Training session tracking, with two-sided verification and a completion countdown
* ✅ Financial records: charges ledger, payments, expenses, reconciliation
* ✅ Smart notifications (in the app, plus WhatsApp and SMS): broadcast, by role, per student, plus automatic ones (payment confirmed, lesson tomorrow, missed lesson, 7- and 1-day course countdown, weekly balance reminder, CEO fraud alerts)
* ✅ CBT: question bank (bulk import and a starter pack), timed exams with a server-enforced clock, random question draw, auto-scoring, answer review
* ✅ Certificates generated automatically on completion from a CEO/developer-editable design, with QR verification, a PDF name list and CEO approval
* ✅ PDF reports: financial, students, outstanding, training/instructor, daily close, student statement, receipts
* ✅ Payment receipt upload & tracking
* ✅ Role-based access: CEO, Admin, Receptionist, Instructor, Student, Developer
* ✅ Mobile-first UI with dark mode, installable PWA
* ✅ Offline: the app opens without a connection, and entries are saved on the device and synced when back online. The cache is cleared on sign-out.
* ✅ Profile pictures: upload a photo (pan and zoom to crop, selfie camera on phones) or pick an avatar made from Lucide icons
* ✅ Animated sign-in with different desktop and mobile layouts, plus a public enrolment form and certificate verification page
* 🟡 DSSP: each student has a DSSP/FRSC reference field and there's a CSV export. A live link to FRSC needs their API access, which they don't offer publicly.

## Project layout

```
server/
  index.js          app, security headers, CSRF guard, maintenance mode, errors
  schema.sql        tables + database-level guards (append-only audit, no-delete triggers)
  auth.js           sessions (httpOnly JWT cookie) + the permission matrix
  audit.js          hash-chained audit log + verifier
  services.js       settings, notifications, progress/eligibility
  jobs.js           daily reminders and fraud sweeps
  pdf.js            receipts, statements, reports
  certs.js          certificate designs, rendering (QR), automatic issue
  messaging.js      WhatsApp (Meta Cloud API) + SMS (Termii) queue, fallback, quiet hours, daily cap
  idempotency.js    exactly-once writes for retries/offline replays
  routes/           auth · people · finance · training · academy (CBT/certs/notifications) · insights (dashboards/reports/oversight/system) · public (verify/enquiries)
public/
  index.html, manifest.webmanifest, sw.js, css/app.css
  js/core.js        safe templating (auto-escaped), API client (cache, retry, offline outbox), modals, components
  js/icons.js       official Lucide icons (ISC), generated from lucide-static
  fonts/            OFL certificate fonts
  js/app.js         shell, router, role navigation
  js/views/*.js     one module per area
_legacy/            the previous Supabase version (git-ignored; delete when you're happy)
```

When you ship front-end changes, bump `VERSION` in `public/sw.js` so installed apps pick them up.
