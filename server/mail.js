// Outgoing email (password-reset links). Configured with SMTP_* variables; without them email is simply off.
// Works with any SMTP service: Gmail/Yahoo app passwords, Brevo, Zoho, a hosting company's mailbox, etc.
const enabled = () => !!(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);

let transport = null;
function tx() {
  if (!transport) {
    const port = Number(process.env.SMTP_PORT) || 587;
    transport = require('nodemailer').createTransport({
      host: process.env.SMTP_HOST, port, secure: port === 465,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
      requireTLS: port !== 465, // never send a reset link over an unencrypted connection
      connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 15_000,
    });
  }
  return transport;
}

async function send({ to, subject, text, html }) {
  if (!enabled()) throw new Error('Email is not configured');
  const from = process.env.MAIL_FROM || process.env.SMTP_USER;
  return tx().sendMail({ from, to, subject, text, html });
}

module.exports = { enabled, send };
