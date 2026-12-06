const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const { TRIAL_DAYS, PLANS } = require('../plans');
const { isValidTimezone } = require('../engine/time');

const router = express.Router();
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

router.get('/signup', (req, res) => {
  if (req.user) return res.redirect('/app');
  res.render('signup', { title: 'Start your free trial', values: { plan: req.query.plan || 'starter' }, errors: [] });
});

router.post('/signup', async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const company = String(req.body.company || '').trim().slice(0, 120);
  const password = String(req.body.password || '');
  const plan = PLANS[req.body.plan] ? req.body.plan : 'starter';
  const timezone = isValidTimezone(req.body.timezone) ? req.body.timezone : 'UTC';
  const errors = [];
  if (!company) errors.push('Enter your business name.');
  if (!EMAIL_RE.test(email)) errors.push('Enter a valid email address.');
  if (password.length < 8) errors.push('Use a password of at least 8 characters.');
  if (!errors.length && db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) errors.push('An account with this email already exists. Log in instead.');
  if (errors.length) return res.status(400).render('signup', { title: 'Start your free trial', values: { email, company, plan }, errors });

  const hash = await bcrypt.hash(password, 11);
  const now = Date.now();
  const { lastInsertRowid } = db.prepare(`INSERT INTO users (email, password_hash, company, plan, sub_status, trial_ends_at, timezone, created_at)
    VALUES (?, ?, ?, ?, 'trialing', ?, ?, ?)`).run(email, hash, company, plan, now + TRIAL_DAYS * 86400000, timezone, now);
  req.session.userId = Number(lastInsertRowid);
  req.session.flash = { type: 'success', text: `Welcome to Relaybox! Your ${TRIAL_DAYS}-day free trial of the ${PLANS[plan].name} plan has started.` };
  res.redirect('/app');
});

router.get('/login', (req, res) => {
  if (req.user) return res.redirect('/app');
  res.render('login', { title: 'Log in', values: {}, errors: [] });
});

router.post('/login', async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  const ok = user && (await bcrypt.compare(String(req.body.password || ''), user.password_hash));
  if (!ok) return res.status(401).render('login', { title: 'Log in', values: { email }, errors: ['Incorrect email or password.'] });
  req.session.userId = user.id;
  res.redirect('/app');
});

router.post('/logout', (req, res) => {
  req.session = null;
  res.redirect('/');
});

module.exports = router;
