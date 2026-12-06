// The signed-in customer area: dashboard, automations, mailbox connection and settings.
const express = require('express');
const nodemailer = require('nodemailer');
const db = require('../db');
const { PLANS, entitlement, runsThisMonth, activeAutomationCount } = require('../plans');
const { TYPES, TEMPLATES, defaultConfig, parseConfig, isValidTimezone } = require('../automationTypes');
const { encrypt, decrypt, token } = require('../secrets');
const { matchRule, buildReply, shouldIgnore, imapClient } = require('../engine/autoReply');
const { runScheduled } = require('../engine/scheduler');
const { nextRun } = require('../engine/time');
const { getMailbox } = require('../engine/mailer');

const router = express.Router();

router.use((req, res, next) => {
  if (!req.user) return res.redirect('/login');
  const ent = entitlement(req.user);
  res.locals.ent = ent;
  res.locals.usage = { runs: runsThisMonth(req.user.id), active: activeAutomationCount(req.user.id) };
  res.locals.TYPES = TYPES;
  next();
});

function loadAutomation(req, res, next) {
  const a = db.prepare('SELECT * FROM automations WHERE id = ? AND user_id = ?').get(Number(req.params.id), req.user.id);
  if (!a) return res.status(404).render('error', { title: 'Not found', message: 'That automation does not exist.' });
  a.cfg = JSON.parse(a.config);
  req.automation = a;
  next();
}

function hookUrl(req, a) {
  const base = process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || `${req.protocol}://${req.get('host')}`;
  return `${base}/hooks/${a.webhook_token}`;
}

/** Can the user switch one more automation on under their plan? */
function activationBlocked(user) {
  const ent = entitlement(user);
  if (activeAutomationCount(user.id) >= ent.plan.automations) {
    return `Your ${ent.plan.name} plan allows ${ent.plan.automations} active automations. Pause one or upgrade your plan.`;
  }
  return null;
}

router.get('/', (req, res) => {
  const automations = db.prepare(`
    SELECT a.*, (SELECT COUNT(*) FROM runs r WHERE r.automation_id = a.id AND r.status IN ('sent','simulated')) AS sent_count,
           (SELECT MAX(created_at) FROM runs r WHERE r.automation_id = a.id) AS last_run
    FROM automations a WHERE a.user_id = ? ORDER BY a.created_at DESC`).all(req.user.id);
  const runs = db.prepare(`SELECT r.*, a.name AS automation_name FROM runs r LEFT JOIN automations a ON a.id = r.automation_id
    WHERE r.user_id = ? ORDER BY r.id DESC LIMIT 12`).all(req.user.id);
  res.render('app/dashboard', { title: 'Dashboard', automations, runs, mailbox: getMailbox(req.user.id) });
});

router.get('/automations/new', (req, res) => {
  const type = TYPES[req.query.type] ? req.query.type : null;
  if (!type) return res.render('app/new', { title: 'New automation', templates: TEMPLATES });
  const tpl = TEMPLATES.find((t) => t.key === req.query.template && t.type === type);
  res.render('app/form', {
    title: `New ${TYPES[type].name.toLowerCase()}`, type, errors: [],
    a: { name: tpl ? tpl.name : TYPES[type].name, cfg: tpl ? structuredClone(tpl.config) : defaultConfig(type) },
    mailbox: getMailbox(req.user.id),
  });
});

router.post('/automations', (req, res) => {
  const type = req.body.type;
  const name = String(req.body.name || '').trim().slice(0, 120) || (TYPES[type] && TYPES[type].name);
  const { cfg, errors } = parseConfig(type, req.body);
  if (errors.length) {
    return res.status(400).render('app/form', { title: 'New automation', type, errors, a: { name, cfg }, mailbox: getMailbox(req.user.id) });
  }
  const blocked = activationBlocked(req.user);
  const now = Date.now();
  const next = type === 'scheduled_email' ? nextRun(cfg, now, req.user.timezone) : null;
  const { lastInsertRowid } = db.prepare(`INSERT INTO automations (user_id, type, name, config, active, webhook_token, next_run_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(req.user.id, type, name, JSON.stringify(cfg), blocked ? 0 : 1,
    type === 'form_responder' ? token() : null, next, now, now);
  req.session.flash = blocked
    ? { type: 'warning', text: `Automation saved but paused. ${blocked}` }
    : { type: 'success', text: `“${name}” is live.` };
  res.redirect(`/app/automations/${lastInsertRowid}`);
});

router.get('/automations/:id', loadAutomation, (req, res) => {
  const a = req.automation;
  const runs = db.prepare('SELECT * FROM runs WHERE automation_id = ? ORDER BY id DESC LIMIT 50').all(a.id);
  res.render('app/show', {
    title: a.name, a, runs, mailbox: getMailbox(req.user.id),
    hook: a.type === 'form_responder' ? hookUrl(req, a) : null,
    preview: null, testInput: { from_name: 'Jamie Rivera', from_email: 'jamie@example.com', subject: 'Question about your services', body: 'Hi, how much does your service cost?' },
  });
});

router.get('/automations/:id/edit', loadAutomation, (req, res) => {
  res.render('app/form', { title: `Edit ${req.automation.name}`, type: req.automation.type, errors: [], a: req.automation, mailbox: getMailbox(req.user.id) });
});

router.post('/automations/:id', loadAutomation, (req, res) => {
  const a = req.automation;
  const name = String(req.body.name || '').trim().slice(0, 120) || a.name;
  const { cfg, errors } = parseConfig(a.type, req.body);
  if (errors.length) {
    return res.status(400).render('app/form', { title: `Edit ${a.name}`, type: a.type, errors, a: { ...a, name, cfg }, mailbox: getMailbox(req.user.id) });
  }
  const next = a.type === 'scheduled_email' ? nextRun(cfg, Date.now(), req.user.timezone) : null;
  db.prepare('UPDATE automations SET name = ?, config = ?, next_run_at = ?, updated_at = ? WHERE id = ?')
    .run(name, JSON.stringify(cfg), next, Date.now(), a.id);
  req.session.flash = { type: 'success', text: 'Changes saved.' };
  res.redirect(`/app/automations/${a.id}`);
});

router.post('/automations/:id/toggle', loadAutomation, (req, res) => {
  const a = req.automation;
  if (!a.active) {
    const blocked = activationBlocked(req.user);
    if (blocked) { req.session.flash = { type: 'error', text: blocked }; return res.redirect(`/app/automations/${a.id}`); }
  }
  const next = a.type === 'scheduled_email' && !a.active ? nextRun(a.cfg, Date.now(), req.user.timezone) : a.next_run_at;
  db.prepare('UPDATE automations SET active = ?, next_run_at = ?, updated_at = ? WHERE id = ?').run(a.active ? 0 : 1, next, Date.now(), a.id);
  req.session.flash = { type: 'success', text: a.active ? 'Automation paused.' : 'Automation is live again.' };
  res.redirect(req.body.back === 'dashboard' ? '/app' : `/app/automations/${a.id}`);
});

router.post('/automations/:id/delete', loadAutomation, (req, res) => {
  db.prepare('DELETE FROM automations WHERE id = ?').run(req.automation.id);
  req.session.flash = { type: 'success', text: `Deleted “${req.automation.name}”.` };
  res.redirect('/app');
});

// Preview what an auto-reply would do with a sample email — nothing is sent.
router.post('/automations/:id/test', loadAutomation, (req, res) => {
  const a = req.automation;
  const testInput = {
    from_name: String(req.body.from_name || ''), from_email: String(req.body.from_email || ''),
    subject: String(req.body.subject || ''), body: String(req.body.body || ''),
  };
  const msg = { fromName: testInput.from_name, fromAddress: testInput.from_email, subject: testInput.subject, text: testInput.body, headers: {} };
  const ignored = shouldIgnore(msg, getMailbox(req.user.id)?.email);
  const match = ignored ? { matched: false, why: ignored } : matchRule(a.cfg, msg, req.user.timezone);
  const preview = { ...match, reply: match.matched ? buildReply(req.user, a.cfg, msg) : null };
  const runs = db.prepare('SELECT * FROM runs WHERE automation_id = ? ORDER BY id DESC LIMIT 50').all(a.id);
  res.render('app/show', { title: a.name, a, runs, mailbox: getMailbox(req.user.id), hook: null, preview, testInput });
});

router.post('/automations/:id/run', loadAutomation, async (req, res) => {
  const a = req.automation;
  if (a.type !== 'scheduled_email') return res.redirect(`/app/automations/${a.id}`);
  if (!entitlement(req.user).ok) {
    req.session.flash = { type: 'error', text: entitlement(req.user).reason };
    return res.redirect(`/app/automations/${a.id}`);
  }
  const r = await runScheduled(a, req.user);
  req.session.flash = r.errors.length
    ? { type: 'error', text: `Finished with problems: ${r.errors.join('; ')}` }
    : { type: 'success', text: r.sent ? `Sent ${r.sent} email(s).` : `Simulated ${r.simulated} email(s) — connect a mailbox to send for real.` };
  res.redirect(`/app/automations/${a.id}`);
});

router.post('/automations/:id/rotate', loadAutomation, (req, res) => {
  if (req.automation.type === 'form_responder') {
    db.prepare('UPDATE automations SET webhook_token = ? WHERE id = ?').run(token(), req.automation.id);
    req.session.flash = { type: 'success', text: 'A new form URL was generated. Update it on your website — the old one no longer works.' };
  }
  res.redirect(`/app/automations/${req.automation.id}`);
});

// ---- Mailbox connection ----

const PRESETS = {
  gmail: { imap_host: 'imap.gmail.com', imap_port: 993, imap_secure: 1, smtp_host: 'smtp.gmail.com', smtp_port: 465, smtp_secure: 1 },
  outlook: { imap_host: 'outlook.office365.com', imap_port: 993, imap_secure: 1, smtp_host: 'smtp.office365.com', smtp_port: 587, smtp_secure: 0 },
  zoho: { imap_host: 'imap.zoho.com', imap_port: 993, imap_secure: 1, smtp_host: 'smtp.zoho.com', smtp_port: 465, smtp_secure: 1 },
};

router.get('/mailbox', (req, res) => {
  res.render('app/mailbox', { title: 'Mailbox', mailbox: getMailbox(req.user.id), presets: PRESETS, errors: [], values: null });
});

function mailboxFromBody(b, existing) {
  const preset = PRESETS[b.provider] || {};
  const pick = (k, cast = String) => (preset[k] != null ? preset[k] : cast(b[k] ?? ''));
  const v = {
    provider: b.provider || 'custom',
    from_name: String(b.from_name || '').trim().slice(0, 120),
    email: String(b.email || '').trim().toLowerCase(),
    username: String(b.username || b.email || '').trim(),
    imap_host: pick('imap_host').trim(), imap_port: Number(pick('imap_port', Number)) || 993, imap_secure: b.provider && preset.imap_host ? preset.imap_secure : (b.imap_secure ? 1 : 0),
    smtp_host: pick('smtp_host').trim(), smtp_port: Number(pick('smtp_port', Number)) || 587, smtp_secure: b.provider && preset.smtp_host ? preset.smtp_secure : (b.smtp_secure ? 1 : 0),
    // Gmail and Outlook show app passwords in groups ("abcd efgh ijkl mnop"); the spaces are not part of it.
    password: (PRESETS[b.provider] ? String(b.password || '').replace(/\s+/g, '') : String(b.password || ''))
      || (existing ? decrypt(existing.password_enc) : ''),
  };
  const errors = [];
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email)) errors.push('Enter the email address of the mailbox.');
  if (!v.imap_host || !v.smtp_host) errors.push('IMAP and SMTP servers are required.');
  if (!v.password) errors.push('Enter the mailbox password or app password.');
  return { v, errors };
}

async function verifyMailbox(v) {
  const mb = { ...v, password_enc: encrypt(v.password) };
  const client = imapClient(mb);
  try { await client.connect(); await client.logout(); } catch (e) { throw new Error(`Incoming mail (IMAP) failed: ${e.responseText || e.message}`); }
  const t = nodemailer.createTransport({ host: v.smtp_host, port: v.smtp_port, secure: !!v.smtp_secure, auth: { user: v.username, pass: v.password }, connectionTimeout: 15000 });
  try { await t.verify(); } catch (e) { throw new Error(`Outgoing mail (SMTP) failed: ${e.message}`); }
}

router.post('/mailbox', async (req, res) => {
  const existing = getMailbox(req.user.id);
  const { v, errors } = mailboxFromBody(req.body, existing);
  if (!errors.length) {
    try { await verifyMailbox(v); } catch (e) { errors.push(e.message); }
  }
  if (errors.length) {
    return res.status(400).render('app/mailbox', { title: 'Mailbox', mailbox: existing, presets: PRESETS, errors, values: { ...v, password: '' } });
  }
  db.prepare(`INSERT INTO mailboxes (user_id, from_name, email, imap_host, imap_port, imap_secure, smtp_host, smtp_port, smtp_secure, username, password_enc, last_uid, uid_validity)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL)
    ON CONFLICT(user_id) DO UPDATE SET from_name = excluded.from_name, email = excluded.email, imap_host = excluded.imap_host, imap_port = excluded.imap_port,
      imap_secure = excluded.imap_secure, smtp_host = excluded.smtp_host, smtp_port = excluded.smtp_port, smtp_secure = excluded.smtp_secure,
      username = excluded.username, password_enc = excluded.password_enc, last_uid = 0, uid_validity = NULL, last_error = NULL`)
    .run(req.user.id, v.from_name, v.email, v.imap_host, v.imap_port, v.imap_secure, v.smtp_host, v.smtp_port, v.smtp_secure, v.username, encrypt(v.password));
  req.session.flash = { type: 'success', text: `Connected ${v.email}. Relaybox will start watching for new emails within a minute.` };
  res.redirect('/app/mailbox');
});

router.post('/mailbox/delete', (req, res) => {
  db.prepare('DELETE FROM mailboxes WHERE user_id = ?').run(req.user.id);
  req.session.flash = { type: 'success', text: 'Mailbox disconnected. Its password has been deleted.' };
  res.redirect('/app/mailbox');
});

// ---- Account settings ----

router.get('/settings', (req, res) => {
  const zones = Intl.supportedValuesOf('timeZone');
  if (!zones.includes('UTC')) zones.unshift('UTC');
  res.render('app/settings', { title: 'Settings', timezones: zones });
});

router.post('/settings', (req, res) => {
  const company = String(req.body.company || '').trim().slice(0, 120) || req.user.company;
  const tz = isValidTimezone(req.body.timezone) ? req.body.timezone : req.user.timezone;
  db.prepare('UPDATE users SET company = ?, timezone = ? WHERE id = ?').run(company, tz, req.user.id);
  // Re-plan scheduled emails in the new timezone.
  for (const a of db.prepare(`SELECT * FROM automations WHERE user_id = ? AND type = 'scheduled_email' AND active = 1`).all(req.user.id)) {
    db.prepare('UPDATE automations SET next_run_at = ? WHERE id = ?').run(nextRun(JSON.parse(a.config), Date.now(), tz), a.id);
  }
  req.session.flash = { type: 'success', text: 'Settings saved.' };
  res.redirect('/app/settings');
});

module.exports = router;
