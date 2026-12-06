// Form auto-responders: a website form posts to a unique URL; the customer gets an instant
// personalised reply and the business gets a notification with every field.
const { canSend } = require('../plans');
const { sendAs } = require('./mailer');
const { render } = require('./template');
const { recordRun } = require('./runs');

const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

function cleanFields(body) {
  const out = {};
  for (const [k, v] of Object.entries(body || {})) {
    if (k.startsWith('_')) continue; // _redirect etc.
    out[String(k).slice(0, 64)] = Array.isArray(v) ? v.join(', ') : String(v ?? '').slice(0, 5000);
  }
  return out;
}

async function handleSubmission(automation, user, body) {
  const cfg = JSON.parse(automation.config);
  const fields = cleanFields(body);
  const email = (fields[cfg.email_field || 'email'] || '').trim();
  if (!EMAIL_RE.test(email)) {
    recordRun(automation, 'skipped', `Submission without a valid “${cfg.email_field || 'email'}” field`);
    return { ok: false, status: 400, error: `A valid "${cfg.email_field || 'email'}" field is required.` };
  }
  const quota = canSend(user);
  if (!quota.ok) {
    recordRun(automation, 'skipped', quota.reason);
    return { ok: false, status: 402, error: 'This form is temporarily unavailable.' };
  }
  const vars = { ...fields, company: user.company, first_name: String(fields.name || fields.first_name || '').split(/\s+/)[0] };
  try {
    const res = await sendAs(user, { to: email, subject: render(cfg.reply_subject, vars), text: render(cfg.reply_body, vars) });
    recordRun(automation, res.mode, `Auto-response sent to ${email}`);
    if (cfg.notify_email) {
      const lines = Object.entries(fields).map(([k, v]) => `${k}: ${v}`).join('\n');
      const n = await sendAs(user, {
        to: cfg.notify_email,
        subject: `New submission: ${automation.name}`,
        text: `A new form submission arrived via Relaybox.\n\n${lines}\n\nAn automatic reply was sent to ${email}.`,
        autoReply: false,
      });
      recordRun(automation, n.mode, `Team notified at ${cfg.notify_email}`);
    }
    return { ok: true, redirect: cfg.redirect_url || null };
  } catch (err) {
    recordRun(automation, 'error', `Sending to ${email} failed: ${err.message}`);
    return { ok: false, status: 502, error: 'Could not send the confirmation email.' };
  }
}

module.exports = { handleSubmission };
