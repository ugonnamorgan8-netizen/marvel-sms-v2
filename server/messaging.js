// WhatsApp + SMS delivery for in-app notifications.
//
// Every notification is still stored in-app. When messaging is on, notify() also queues one outbound message per
// recipient (in the same transaction), and a dispatcher sends the queue:
//   • WhatsApp: Meta's official WhatsApp Cloud API, using one approved "utility" template (business-initiated
//     WhatsApp messages must use a pre-approved template).
//   • SMS: Termii (Nigerian provider; the DND/transactional route reaches numbers on Do-Not-Disturb).
// Mode "whatsapp_then_sms" (default) tries WhatsApp and falls back to SMS if it fails (e.g. the number isn't on WhatsApp).
//
// Provider keys live in environment variables only (never in the database or backups):
//   TERMII_API_KEY, TERMII_SENDER_ID, TERMII_CHANNEL (dnd|generic, default dnd), TERMII_BASE_URL
//   WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID, WHATSAPP_TEMPLATE (default school_update), WHATSAPP_TEMPLATE_LANG (en),
//   WHATSAPP_GRAPH_URL (default https://graph.facebook.com/v23.0)
const db = require('./db');

const env = (k, d = '') => (process.env[k] || d).trim();
const providers = () => ({
  sms: !!(env('TERMII_API_KEY') && env('TERMII_SENDER_ID')),
  whatsapp: !!(env('WHATSAPP_TOKEN') && env('WHATSAPP_PHONE_NUMBER_ID')),
});

// Which notification kinds go out by WhatsApp/SMS (settings.messaging.kinds keys → notification kinds).
const KIND_GROUP = { payment: 'payment', session: 'session', exam: 'exam', certificate: 'exam', alert: 'alert', system: 'alert', info: 'info' };
const groupOf = (kind) => KIND_GROUP[kind] || 'info';

/** Nigerian-first phone normalisation to international digits (2348012345678). Returns null if unusable. */
function normPhone(p) {
  let d = String(p || '').replace(/[^\d+]/g, '');
  if (d.startsWith('+')) d = d.slice(1);
  if (d.startsWith('00')) d = d.slice(2);
  if (/^0[789]\d{9}$/.test(d)) return '234' + d.slice(1);
  if (/^[789][01]\d{8}$/.test(d)) return '234' + d;
  if (/^234[789]\d{9}$/.test(d)) return d;
  if (/^[1-9]\d{9,14}$/.test(d) && !d.startsWith('234')) return d; // other countries, already international
  return null;
}

/** SMS-safe text: GSM-friendly characters, at most 2 SMS segments. */
function smsText(s) {
  const t = String(s)
    .replace(/₦/g, 'N').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...')
    .replace(/[^\x20-\x7E\n]/g, '').replace(/[ \t]+/g, ' ').trim();
  return t.length > 300 ? t.slice(0, 297) + '...' : t;
}
/** WhatsApp template parameters may not contain new lines, tabs or 4+ spaces in a row. */
const waParam = (s, max = 900) => String(s).replace(/[\r\n\t]+/g, ' ').replace(/ {4,}/g, '   ').trim().slice(0, max);

function appUrl(link) {
  const base = (env('PUBLIC_URL') || '').replace(/\/$/, '');
  if (!base) return '';
  return base + '/' + (link && link.startsWith('#') ? link : '');
}

/**
 * Queue messages for a notification (called by notify(), inside its transaction).
 * to: { all } | { role } | { roles } | { user };  n: { id, title, body, kind, link, by }
 */
async function enqueue(client, to, n, s) {
  const m = s.messaging || {};
  const p = providers();
  if (!m.enabled || (!p.sms && !p.whatsapp)) return 0;
  const group = groupOf(n.kind);
  if (m.kinds && m.kinds[group] === false) return 0;
  const where = to.user ? 'u.id = $1' : to.role ? 'u.role = $1' : to.roles ? 'u.role = ANY($1)' : 'TRUE';
  const param = to.user ? [to.user] : to.role ? [to.role] : to.roles ? [to.roles] : [];
  const recipients = await client.many(
    `SELECT u.id, u.full_name, u.phone, u.notify_whatsapp, u.notify_sms FROM users u
      WHERE ${where} AND u.status = 'active' AND u.phone IS NOT NULL ${n.by ? `AND u.id <> ${Number(n.by)}` : ''}`, param);
  const mode = m.mode || 'whatsapp_then_sms';
  const rows = { user: [], channel: [], phone: [], first: [] };
  for (const r of recipients) {
    const phone = normPhone(r.phone);
    if (!phone) continue;
    const wantWa = p.whatsapp && r.notify_whatsapp && mode !== 'sms';
    const wantSms = p.sms && r.notify_sms && mode !== 'whatsapp';
    const channels = mode === 'both' ? [wantWa && 'whatsapp', wantSms && 'sms'] : [wantWa ? 'whatsapp' : wantSms ? 'sms' : null];
    for (const ch of channels.filter(Boolean)) {
      rows.user.push(r.id); rows.channel.push(ch); rows.phone.push(phone);
      rows.first.push(String(r.full_name || '').split(/\s+/)[0].slice(0, 40));
    }
  }
  const queued = rows.user.length;
  if (queued) {
    await client.query(
      `INSERT INTO outbound_messages (notification_id, user_id, channel, to_phone, first_name, kind, title, body, link)
       SELECT $1, t.u, t.c, t.p, t.f, $6, $7, $8, $9 FROM unnest($2::bigint[], $3::text[], $4::text[], $5::text[]) AS t(u, c, p, f)`,
      [n.id, rows.user, rows.channel, rows.phone, rows.first, group, String(n.title).slice(0, 160), String(n.body).slice(0, 1000), n.link || null]);
  }
  if (queued) pending = true;
  return queued;
}

// ───────────── Providers ─────────────
async function post(url, body, headers = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 15_000);
  try {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal: ctl.signal });
    const text = await r.text();
    let data; try { data = JSON.parse(text); } catch { data = { raw: text.slice(0, 300) }; }
    return { ok: r.ok, status: r.status, data };
  } finally { clearTimeout(t); }
}

async function sendSms(msg, school) {
  const sms = smsText(`${school}: ${msg.title}. ${msg.body}`);
  const r = await post(`${env('TERMII_BASE_URL', 'https://api.ng.termii.com').replace(/\/$/, '')}/api/sms/send`, {
    api_key: env('TERMII_API_KEY'), to: msg.to_phone, from: env('TERMII_SENDER_ID'), sms, type: 'plain', channel: env('TERMII_CHANNEL', 'dnd'),
  });
  const id = r.data?.message_id || r.data?.messageId;
  if (r.ok && (id || /success/i.test(r.data?.message || ''))) return { ok: true, ref: String(id || '') };
  return { ok: false, permanent: r.status === 400 || r.status === 401 || r.status === 403, error: `Termii ${r.status}: ${r.data?.message || r.data?.raw || 'error'}`.slice(0, 300) };
}

async function sendWhatsapp(msg, school) {
  const link = appUrl(msg.link);
  const text = waParam(`${msg.title}. ${msg.body}${link ? ` Open the app: ${link}` : ''}`);
  const r = await post(`${env('WHATSAPP_GRAPH_URL', 'https://graph.facebook.com/v23.0').replace(/\/$/, '')}/${env('WHATSAPP_PHONE_NUMBER_ID')}/messages`, {
    messaging_product: 'whatsapp', recipient_type: 'individual', to: msg.to_phone, type: 'template',
    template: {
      name: env('WHATSAPP_TEMPLATE', 'school_update'), language: { code: env('WHATSAPP_TEMPLATE_LANG', 'en') },
      components: [{ type: 'body', parameters: [{ type: 'text', text: waParam(msg.first_name || 'there', 60) }, { type: 'text', text }] }],
    },
  }, { Authorization: `Bearer ${env('WHATSAPP_TOKEN')}` });
  const id = r.data?.messages?.[0]?.id;
  if (r.ok && id) return { ok: true, ref: id };
  const e = r.data?.error || {};
  // 131026 = not a WhatsApp user / can't receive; 131030 = number not allowed (test mode); 132xxx = template problems.
  const permanent = [131026, 131030, 131047, 131051, 470].includes(e.code) || String(e.code || '').startsWith('132') || r.status === 400;
  return { ok: false, permanent, fallback: true, error: `WhatsApp ${r.status}${e.code ? ' #' + e.code : ''}: ${e.message || r.data?.raw || 'error'}`.slice(0, 300) };
}

// ───────────── Dispatcher ─────────────
let pending = true; // check once after start-up
let running = null;
let lastRun = 0;

function lagosHHMM(d = new Date()) {
  return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Africa/Lagos' }).format(d);
}
function inQuietHours(m) {
  const q = m.quiet || {};
  if (!q.start || !q.end || q.start === q.end) return false;
  const now = lagosHHMM();
  return q.start < q.end ? now >= q.start && now < q.end : now >= q.start || now < q.end;
}

async function dispatch() {
  const { getSettings, notify } = require('./services');
  const s = await getSettings();
  const m = s.messaging || {};
  const p = providers();
  lastRun = Date.now();
  pending = false;
  // Recover rows stuck in "sending" (instance frozen mid-send), and expire anything older than a day.
  await db.query(`UPDATE outbound_messages SET status='queued' WHERE status='sending' AND updated_at < now() - interval '10 minutes'`);
  await db.query(`UPDATE outbound_messages SET status='skipped', error='Expired before it could be sent' WHERE status='queued' AND created_at < now() - interval '24 hours'`);
  if (!m.enabled) return { sent: 0 };
  const quiet = inQuietHours(m);
  const sentToday = (await db.one(`SELECT count(*)::int AS n FROM outbound_messages WHERE status IN ('sent','sending') AND (created_at AT TIME ZONE $1)::date = (now() AT TIME ZONE $1)::date`, [db.TZ])).n;
  let budget = Math.max(0, (m.daily_limit || 300) - sentToday);
  if (!budget) {
    const flagged = await db.one(`SELECT 1 FROM notifications WHERE title='Daily message limit reached' AND created_at > (now() AT TIME ZONE $1)::date AT TIME ZONE $1`, [db.TZ]);
    if (!flagged) await notify({ role: 'ceo' }, { title: 'Daily message limit reached', body: `WhatsApp/SMS sending paused for today after ${m.daily_limit} messages. Raise the limit in Settings → Messaging if this is expected.`, kind: 'system' }, db, { noMessaging: true });
    return { sent: 0, capped: true };
  }
  const batch = await db.many(
    `UPDATE outbound_messages SET status='sending', attempts=attempts+1, updated_at=now()
      WHERE id IN (SELECT id FROM outbound_messages WHERE status='queued' AND next_attempt_at <= now() ${quiet ? "AND kind = 'alert'" : ''}
                   ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED)
      RETURNING *`, [Math.min(25, budget)]);
  let sent = 0;
  for (const msg of batch) {
    let r;
    try {
      if (msg.channel === 'whatsapp' && !p.whatsapp) r = { ok: false, permanent: true, fallback: true, error: 'WhatsApp is not configured' };
      else if (msg.channel === 'sms' && !p.sms) r = { ok: false, permanent: true, error: 'SMS is not configured' };
      else r = msg.channel === 'whatsapp' ? await sendWhatsapp(msg, s.school.name) : await sendSms(msg, s.school.name);
    } catch (e) {
      r = { ok: false, permanent: false, error: String(e.name === 'AbortError' ? 'Provider timed out' : e.message).slice(0, 300) };
    }
    if (r.ok) {
      sent++;
      await db.query(`UPDATE outbound_messages SET status='sent', provider_ref=$2, sent_at=now(), error=NULL, updated_at=now() WHERE id=$1`, [msg.id, r.ref || null]);
      continue;
    }
    const giveUp = r.permanent || msg.attempts >= 3;
    await db.query(
      `UPDATE outbound_messages SET status=$2, error=$3, next_attempt_at = now() + make_interval(mins => $4), updated_at=now() WHERE id=$1`,
      [msg.id, giveUp ? 'failed' : 'queued', r.error, 2 ** msg.attempts]);
    // WhatsApp didn't work for this person → send the same message by SMS instead.
    if (giveUp && r.fallback && msg.channel === 'whatsapp' && (m.mode || 'whatsapp_then_sms') === 'whatsapp_then_sms' && p.sms) {
      const u = await db.one('SELECT notify_sms FROM users WHERE id=$1', [msg.user_id]);
      if (u?.notify_sms) {
        await db.query(
          `INSERT INTO outbound_messages (notification_id, user_id, channel, to_phone, kind, title, body, link, first_name, fallback_of)
           VALUES ($1,$2,'sms',$3,$4,$5,$6,$7,$8,$9)`,
          [msg.notification_id, msg.user_id, msg.to_phone, msg.kind, msg.title, msg.body, msg.link, msg.first_name, msg.id]);
        pending = true;
      }
    }
  }
  if (batch.length === Math.min(25, budget) && batch.length) pending = true; // more waiting
  return { sent, processed: batch.length };
}

/** Run the dispatcher if there may be work (throttled; one run at a time per instance). */
function kick({ force = false } = {}) {
  if (running) return running;
  if (!force && !pending && Date.now() - lastRun < 120_000) return null;
  const run = dispatch()
    .catch((e) => { pending = false; console.error('[messaging] dispatch failed', e.message); return { sent: 0, error: true }; })
    .then((r) => { if (running === run) running = null; return pending ? kick({ force: true }) || r : r; });
  running = run;
  return running;
}

/** Express hook: after each API response, send anything that was queued (kept alive on Vercel via waitUntil). */
function afterResponse(_req, res, next) {
  res.on('finish', () => {
    const p = kick();
    if (p && process.env.VERCEL) { try { require('@vercel/functions').waitUntil(p); } catch { /* not available locally */ } }
  });
  next();
}

/** Send one test message straight away (Settings → Messaging → Send test). */
async function sendTest(channel, phone, school) {
  const to = normPhone(phone);
  if (!to) return { ok: false, error: 'Enter a valid phone number, e.g. 08031234567' };
  const p = providers();
  if (!p[channel]) return { ok: false, error: `${channel === 'sms' ? 'SMS' : 'WhatsApp'} is not configured on the server yet` };
  const msg = { to_phone: to, title: 'Test message', body: 'WhatsApp/SMS notifications from the school app are working.', link: '#/', first_name: 'there' };
  try { return channel === 'sms' ? await sendSms(msg, school) : await sendWhatsapp(msg, school); }
  catch (e) { return { ok: false, error: e.message }; }
}

module.exports = { providers, enqueue, dispatch, kick, afterResponse, sendTest, normPhone, smsText, groupOf };
