// Inbox auto-replies: watch a connected IMAP inbox and answer new mail that matches a rule.
const { ImapFlow } = require('imapflow');
const { simpleParser } = require('mailparser');
const db = require('../db');
const { decrypt } = require('../secrets');
const { canSend, entitlement } = require('../plans');
const { sendAs } = require('./mailer');
const { render } = require('./template');
const { recordRun } = require('./runs');
const { withinHours } = require('./time');

const NO_REPLY = /(no-?reply|do-?not-?reply|mailer-daemon|postmaster|bounce|notifications?@)/i;

/** Reasons not to auto-reply at all, regardless of rules (prevents mail loops and replying to bulk mail). */
function shouldIgnore(msg, mailboxEmail) {
  const from = (msg.fromAddress || '').toLowerCase();
  if (!from) return 'no sender address';
  if (mailboxEmail && from === mailboxEmail.toLowerCase()) return 'sent by this mailbox';
  if (NO_REPLY.test(from)) return 'sender is an automated address';
  const h = msg.headers || {};
  const autoSubmitted = String(h['auto-submitted'] || 'no').toLowerCase();
  if (autoSubmitted !== 'no') return 'message is itself an automatic reply';
  if (/bulk|list|junk/i.test(String(h.precedence || ''))) return 'bulk or mailing-list message';
  if (h['list-id'] || h['list-unsubscribe']) return 'mailing-list message';
  return null;
}

/** Does an automation's rule match this message? Returns { matched, why }. */
function matchRule(cfg, msg, tz, now = Date.now()) {
  if (cfg.when === 'outside_hours' && withinHours(now, tz, cfg.hours)) {
    return { matched: false, why: 'inside business hours' };
  }
  if (cfg.match === 'keywords') {
    const words = cfg.keywords.split(',').map((w) => w.trim().toLowerCase()).filter(Boolean);
    const hay = [
      cfg.match_in !== 'body' ? msg.subject : '',
      cfg.match_in !== 'subject' ? msg.text : '',
    ].join('\n').toLowerCase();
    const hit = words.find((w) => hay.includes(w));
    if (!hit) return { matched: false, why: 'no keyword found' };
    return { matched: true, why: `keyword “${hit}”` };
  }
  return { matched: true, why: cfg.when === 'outside_hours' ? 'outside business hours' : 'every new email' };
}

function templateVars(user, msg) {
  const name = msg.fromName || (msg.fromAddress || '').split('@')[0];
  return {
    sender_name: name,
    first_name: String(name).split(/\s+/)[0],
    sender_email: msg.fromAddress,
    subject: msg.subject || '(no subject)',
    company: user.company,
    date: new Date().toLocaleDateString('en-US', { dateStyle: 'long', timeZone: user.timezone }),
  };
}

function buildReply(user, cfg, msg) {
  const vars = templateVars(user, msg);
  return {
    subject: render(cfg.reply_subject || 'Re: {{subject}}', vars),
    text: render(cfg.reply_body, vars),
  };
}

/** Pick the first active auto-reply automation whose rule matches. */
function pickAutomation(automations, msg, tz) {
  for (const a of automations) {
    const cfg = JSON.parse(a.config);
    const res = matchRule(cfg, msg, tz);
    if (res.matched) return { automation: a, cfg, why: res.why };
  }
  return null;
}

function recentlyReplied(automationId, sender, cooldownHours) {
  if (!cooldownHours) return false;
  const since = Date.now() - cooldownHours * 3600 * 1000;
  return !!db.prepare('SELECT 1 FROM reply_log WHERE automation_id = ? AND sender = ? AND sent_at > ? LIMIT 1')
    .get(automationId, sender.toLowerCase(), since);
}

async function handleIncoming(user, mb, automations, msg) {
  if (shouldIgnore(msg, mb.email)) return;
  const pick = pickAutomation(automations, msg, user.timezone);
  if (!pick) return;
  const { automation, cfg, why } = pick;
  if (recentlyReplied(automation.id, msg.fromAddress, Number(cfg.cooldown_hours))) {
    recordRun(automation, 'skipped', `Already replied to ${msg.fromAddress} within ${cfg.cooldown_hours}h`);
    return;
  }
  const quota = canSend(user);
  if (!quota.ok) { recordRun(automation, 'skipped', quota.reason); return; }

  const reply = buildReply(user, cfg, msg);
  try {
    const res = await sendAs(user, {
      to: msg.fromAddress,
      subject: reply.subject,
      text: reply.text,
      inReplyTo: msg.messageId,
      references: msg.messageId,
    });
    db.prepare('INSERT INTO reply_log (automation_id, sender, sent_at) VALUES (?, ?, ?)')
      .run(automation.id, msg.fromAddress.toLowerCase(), Date.now());
    recordRun(automation, res.mode, `Replied to ${msg.fromAddress} (“${msg.subject || 'no subject'}”) — matched ${why}`);
  } catch (err) {
    recordRun(automation, 'error', `Reply to ${msg.fromAddress} failed: ${err.message}`);
  }
}

function toMsg(parsed) {
  const from = parsed.from?.value?.[0] || {};
  // Use the raw header lines: the parser restructures some headers (e.g. List-*), which would hide them.
  const headers = {};
  for (const { key, line } of parsed.headerLines || []) {
    if (!(key in headers)) headers[key] = line.slice(line.indexOf(':') + 1).trim();
  }
  return {
    fromAddress: from.address,
    fromName: from.name,
    subject: parsed.subject || '',
    text: parsed.text || '',
    messageId: parsed.messageId,
    headers,
  };
}

function imapClient(mb) {
  return new ImapFlow({
    host: mb.imap_host, port: mb.imap_port, secure: !!mb.imap_secure,
    auth: { user: mb.username, pass: decrypt(mb.password_enc) },
    logger: false,
  });
}

/** Check one business's inbox for new mail since the last check. */
async function pollMailbox(user, mb, automations) {
  const client = imapClient(mb);
  await client.connect();
  const lock = await client.getMailboxLock('INBOX');
  try {
    const box = client.mailbox;
    const validity = String(box.uidValidity);
    // First check (or the server reset UIDs): start from "now" so old mail never gets replied to.
    if (mb.uid_validity !== validity) {
      db.prepare('UPDATE mailboxes SET last_uid = ?, uid_validity = ?, last_checked_at = ?, last_error = NULL WHERE user_id = ?')
        .run(Math.max(0, box.uidNext - 1), validity, Date.now(), user.id);
      return;
    }
    let maxUid = mb.last_uid;
    const fresh = [];
    for await (const m of client.fetch(`${mb.last_uid + 1}:*`, { uid: true, source: true }, { uid: true })) {
      if (m.uid <= mb.last_uid) continue; // "*" can return the last message again
      fresh.push(m);
      maxUid = Math.max(maxUid, m.uid);
    }
    for (const m of fresh) {
      await handleIncoming(user, mb, automations, toMsg(await simpleParser(m.source)));
    }
    db.prepare('UPDATE mailboxes SET last_uid = ?, last_checked_at = ?, last_error = NULL WHERE user_id = ?')
      .run(maxUid, Date.now(), user.id);
  } finally {
    lock.release();
    await client.logout().catch(() => {});
  }
}

let running = false;
async function pollAll() {
  if (running) return;
  running = true;
  try {
    const rows = db.prepare(`
      SELECT DISTINCT u.id FROM users u
      JOIN mailboxes m ON m.user_id = u.id AND m.imap_host IS NOT NULL
      JOIN automations a ON a.user_id = u.id AND a.type = 'auto_reply' AND a.active = 1`).all();
    for (const { id } of rows) {
      const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
      if (!entitlement(user).ok) continue;
      const mb = db.prepare('SELECT * FROM mailboxes WHERE user_id = ?').get(id);
      const automations = db.prepare(`SELECT * FROM automations WHERE user_id = ? AND type = 'auto_reply' AND active = 1 ORDER BY id`).all(id);
      try {
        await pollMailbox(user, mb, automations);
      } catch (err) {
        db.prepare('UPDATE mailboxes SET last_error = ?, last_checked_at = ? WHERE user_id = ?')
          .run(String(err.responseText || err.message).slice(0, 300), Date.now(), id);
      }
    }
  } finally {
    running = false;
  }
}

function start(intervalMs) {
  setTimeout(pollAll, 5000);
  return setInterval(pollAll, intervalMs);
}

module.exports = { start, pollAll, matchRule, buildReply, shouldIgnore, imapClient };
