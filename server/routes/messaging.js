// WhatsApp / SMS notification settings (CEO + developer), delivery log, test sends, and each user's own preferences.
const router = require('express').Router();
const db = require('../db');
const audit = require('../audit');
const msg = require('../messaging');
const { requirePerm } = require('../auth');
const { getSettings, setSetting, notify } = require('../services');
const { h, num, oneOf, bad } = require('../util');
const { rateLimit, store } = require('../ratelimit');

const testLimiter = rateLimit({ windowMs: 10 * 60_000, limit: 10, standardHeaders: true, legacyHeaders: false, store: store('msgtest'), message: { error: 'Too many test messages. Wait a few minutes.' } });
const hhmm = (v, d) => (/^\d{2}:\d{2}$/.test(String(v || '')) ? v : d);
const last4 = (v) => (v ? '…' + String(v).slice(-4) : null);

router.get('/messaging-setup', requirePerm('messaging.setup'), h(async (_req, res) => {
  const s = await getSettings();
  const p = msg.providers();
  const [today, coverage, recent] = await Promise.all([
    db.many(`SELECT channel, status, count(*)::int AS n FROM outbound_messages
              WHERE (created_at AT TIME ZONE $1)::date = (now() AT TIME ZONE $1)::date GROUP BY 1, 2`, [db.TZ]),
    db.many(`SELECT role, count(*)::int AS total, count(*) FILTER (WHERE phone IS NOT NULL AND length(regexp_replace(phone, '\\D', '', 'g')) >= 10)::int AS with_phone,
                    count(*) FILTER (WHERE NOT notify_whatsapp AND NOT notify_sms)::int AS opted_out
               FROM users WHERE status = 'active' GROUP BY role ORDER BY role`),
    db.many(`SELECT m.id, m.channel, m.status, m.kind, m.title, m.error, m.attempts, m.created_at, m.sent_at, m.fallback_of,
                    u.full_name, u.role, '…' || right(m.to_phone, 4) AS to_hint
               FROM outbound_messages m LEFT JOIN users u ON u.id = m.user_id ORDER BY m.id DESC LIMIT 60`),
  ]);
  res.json({
    settings: s.messaging,
    providers: {
      sms: { configured: p.sms, provider: 'Termii', sender_id: process.env.TERMII_SENDER_ID || null, route: process.env.TERMII_CHANNEL || 'dnd' },
      whatsapp: { configured: p.whatsapp, provider: 'WhatsApp Cloud API (Meta)', phone_number_id: last4(process.env.WHATSAPP_PHONE_NUMBER_ID), template: process.env.WHATSAPP_TEMPLATE || 'school_update', language: process.env.WHATSAPP_TEMPLATE_LANG || 'en' },
    },
    today, coverage, recent,
  });
}));

router.put('/messaging-setup', requirePerm('messaging.setup'), h(async (req, res) => {
  const s = await getSettings();
  const b = req.body || {};
  const kinds = {};
  for (const k of ['payment', 'session', 'exam', 'alert', 'info']) kinds[k] = b.kinds ? b.kinds[k] !== false : s.messaging.kinds?.[k] !== false;
  const v = {
    enabled: !!b.enabled,
    mode: oneOf(b.mode || 'whatsapp_then_sms', 'Delivery', ['whatsapp_then_sms', 'both', 'whatsapp', 'sms'], { required: true }),
    kinds,
    daily_limit: num(b.daily_limit ?? s.messaging.daily_limit, 'Daily limit', { required: true, int: true, min: 10, max: 20000 }),
    quiet: { start: hhmm(b.quiet?.start, s.messaging.quiet?.start || '21:00'), end: hhmm(b.quiet?.end, s.messaging.quiet?.end || '07:00') },
  };
  const p = msg.providers();
  if (v.enabled && !p.sms && !p.whatsapp) throw bad('No WhatsApp or SMS provider is set up on the server yet. Add the provider keys first (see the setup guide below).');
  await setSetting('messaging', v, req.user.id);
  await audit.log(req, 'settings.messaging_changed', 'settings', 'messaging', { before: s.messaging, after: v });
  if (req.user.role !== 'ceo') await notify({ role: 'ceo' }, { title: 'Messaging settings changed', body: `${req.user.full_name} changed WhatsApp/SMS notification settings (${v.enabled ? 'on' : 'off'}).`, kind: 'system', link: '#/settings?tab=messaging', by: req.user.id }, db, { noMessaging: true });
  res.json(v);
}));

router.post('/messaging/test', requirePerm('messaging.setup'), testLimiter, h(async (req, res) => {
  const channel = oneOf(req.body.channel, 'Channel', ['sms', 'whatsapp'], { required: true });
  const s = await getSettings();
  const r = await msg.sendTest(channel, req.body.phone, s.school.name);
  await audit.log(req, 'messaging.test_sent', 'settings', 'messaging', { channel, ok: r.ok, error: r.error || null, to_hint: String(req.body.phone || '').slice(-4) });
  if (!r.ok) throw bad(r.error || 'Sending failed');
  res.json({ ok: true });
}));

/** Send whatever is queued now (e.g. after fixing a provider key). */
router.post('/messaging/flush', requirePerm('messaging.setup'), h(async (_req, res) => {
  const r = await msg.kick({ force: true });
  res.json(r || { sent: 0 });
}));

// ───── Each user's own preferences ─────
router.get('/me/notify-prefs', h(async (req, res) => {
  const u = await db.one('SELECT phone, notify_whatsapp, notify_sms FROM users WHERE id=$1', [req.user.id]);
  const s = await getSettings();
  res.json({ ...u, phone_ok: !!msg.normPhone(u.phone), enabled: !!s.messaging?.enabled, channels: msg.providers() });
}));

router.put('/me/notify-prefs', h(async (req, res) => {
  const v = { notify_whatsapp: req.body.notify_whatsapp !== false, notify_sms: req.body.notify_sms !== false };
  await db.query('UPDATE users SET notify_whatsapp=$2, notify_sms=$3 WHERE id=$1', [req.user.id, v.notify_whatsapp, v.notify_sms]);
  await audit.log(req, 'user.notify_prefs_changed', 'user', req.user.id, v);
  res.json(v);
}));

module.exports = { router };
