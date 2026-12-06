// Public endpoint that website forms post to: /hooks/:token
const express = require('express');
const db = require('../db');
const { handleSubmission } = require('../engine/formResponder');

const router = express.Router();

// Simple per-IP limit so a form can't be used to spam people.
const hits = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < 60000);
  list.push(now);
  hits.set(ip, list);
  if (hits.size > 10000) hits.clear();
  return list.length > 10;
}

router.use((req, res, next) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.set('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(204).end();
  next();
});

router.post('/:token', async (req, res) => {
  const wantsHtml = req.is('application/x-www-form-urlencoded') || req.is('multipart/form-data');
  const fail = (status, error) => (wantsHtml
    ? res.status(status).render('error', { title: 'Form not sent', message: error })
    : res.status(status).json({ ok: false, error }));

  const a = db.prepare(`SELECT * FROM automations WHERE webhook_token = ? AND type = 'form_responder'`).get(req.params.token);
  if (!a) return fail(404, 'This form endpoint does not exist.');
  if (!a.active) return fail(403, 'This form is not accepting submissions right now.');
  if (rateLimited(req.ip)) return fail(429, 'Too many submissions — please wait a minute and try again.');
  if (req.body && req.body._gotcha) return wantsHtml ? res.render('thanks', { title: 'Thank you' }) : res.json({ ok: true }); // honeypot

  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(a.user_id);
  const result = await handleSubmission(a, user, req.body);
  if (!result.ok) return fail(result.status, result.error);
  if (wantsHtml) return result.redirect ? res.redirect(303, result.redirect) : res.render('thanks', { title: 'Thank you', company: user.company });
  res.json({ ok: true });
});

module.exports = router;
