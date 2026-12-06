const nodemailer = require('nodemailer');
const db = require('../db');
const { decrypt } = require('../secrets');
const { textToHtml } = require('./template');

function getMailbox(userId) {
  return db.prepare('SELECT * FROM mailboxes WHERE user_id = ?').get(userId);
}

function mailboxTransport(mb) {
  return nodemailer.createTransport({
    host: mb.smtp_host,
    port: mb.smtp_port,
    secure: !!mb.smtp_secure,
    auth: { user: mb.username, pass: decrypt(mb.password_enc) },
    connectionTimeout: 15000,
  });
}

function platformTransport() {
  if (!process.env.SMTP_HOST) return null;
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === 'true',
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
  });
}

/**
 * Send an email on behalf of a business.
 * Order of preference: the business's own connected mailbox, then the platform SMTP relay,
 * otherwise the email is simulated (logged, not sent) so the app works without any mail setup.
 * Returns { mode: 'sent' | 'simulated', via }.
 */
async function sendAs(user, { to, subject, text, inReplyTo, references, autoReply = true }) {
  const mb = getMailbox(user.id);
  let transport, from, replyTo, via;
  if (mb && mb.smtp_host) {
    transport = mailboxTransport(mb);
    from = { name: mb.from_name || user.company, address: mb.email };
    via = mb.email;
  } else if ((transport = platformTransport())) {
    from = { name: user.company, address: process.env.SMTP_FROM || process.env.SMTP_USER };
    replyTo = user.email;
    via = 'platform relay';
  } else {
    return { mode: 'simulated', via: 'no mail server configured' };
  }
  await transport.sendMail({
    from, to, replyTo, subject, text,
    html: textToHtml(text),
    inReplyTo, references,
    headers: autoReply ? { 'Auto-Submitted': 'auto-replied', 'X-Auto-Response-Suppress': 'All' } : {},
  });
  return { mode: 'sent', via };
}

module.exports = { sendAs, getMailbox, mailboxTransport };
