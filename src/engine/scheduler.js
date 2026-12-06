// Scheduled emails: recurring reminders, check-ins and reports sent on a daily/weekly/monthly schedule.
const db = require('../db');
const { canSend } = require('../plans');
const { sendAs } = require('./mailer');
const { render } = require('./template');
const { recordRun } = require('./runs');
const { nextRun } = require('./time');

function recipients(cfg) {
  return String(cfg.recipients || '').split(/[,\n;]/).map((s) => s.trim()).filter(Boolean);
}

async function runScheduled(automation, user) {
  const cfg = JSON.parse(automation.config);
  const list = recipients(cfg);
  let sent = 0, simulated = 0;
  const errors = [];
  for (const to of list) {
    const quota = canSend(user);
    if (!quota.ok) { errors.push(quota.reason); break; }
    const vars = {
      company: user.company,
      recipient_email: to,
      date: new Date().toLocaleDateString('en-US', { dateStyle: 'long', timeZone: user.timezone }),
    };
    try {
      const res = await sendAs(user, { to, subject: render(cfg.subject, vars), text: render(cfg.body, vars), autoReply: false });
      res.mode === 'sent' ? sent++ : simulated++;
      // Record each delivery separately so monthly usage counts every email.
      recordRun(automation, res.mode, `Scheduled email “${render(cfg.subject, vars)}” to ${to}`);
    } catch (err) {
      errors.push(`${to}: ${err.message}`);
    }
  }
  if (errors.length) recordRun(automation, 'error', errors.join('; '));
  return { sent, simulated, errors };
}

let running = false;
async function tick() {
  if (running) return;
  running = true;
  try {
    const due = db.prepare(`SELECT * FROM automations WHERE type = 'scheduled_email' AND active = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?`).all(Date.now());
    for (const a of due) {
      const user = db.prepare('SELECT * FROM users WHERE id = ?').get(a.user_id);
      const cfg = JSON.parse(a.config);
      // Advance first so a slow or failing send never fires twice.
      db.prepare('UPDATE automations SET next_run_at = ? WHERE id = ?').run(nextRun(cfg, Date.now(), user.timezone), a.id);
      const quota = canSend(user);
      if (!quota.ok) { recordRun(a, 'skipped', quota.reason); continue; }
      await runScheduled(a, user);
    }
  } finally {
    running = false;
  }
}

function start(intervalMs = 30000) {
  return setInterval(tick, intervalMs);
}

module.exports = { start, tick, runScheduled, recipients };
