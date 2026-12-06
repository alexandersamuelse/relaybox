require('dotenv').config({ quiet: true });
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const cookieSession = require('cookie-session');
const db = require('./db');
const { SECRET } = require('./secrets');
const { PLANS, TRIAL_DAYS } = require('./plans');
const { TYPES } = require('./automationTypes');
const autoReply = require('./engine/autoReply');
const scheduler = require('./engine/scheduler');

const app = express();
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, '..', 'views'));
app.set('trust proxy', 1);
app.disable('x-powered-by');

// Stripe needs the raw body to verify signatures, so this comes before the body parsers.
app.post('/billing/webhook', express.raw({ type: 'application/json' }), require('./routes/billing').webhook);

app.use(express.urlencoded({ extended: true, limit: '100kb' }));
app.use(express.json({ limit: '100kb' }));
// Fingerprint assets so browsers fetch the new file right after every deploy.
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const assetCache = {};
const asset = (p) => {
  if (!(p in assetCache)) {
    try { assetCache[p] = p + '?v=' + crypto.createHash('sha1').update(fs.readFileSync(path.join(PUBLIC_DIR, p))).digest('hex').slice(0, 10); }
    catch { assetCache[p] = p; }
  }
  return assetCache[p];
};
app.use(express.static(PUBLIC_DIR, {
  setHeaders: (res, file, stat) => res.setHeader('Cache-Control', 'public, max-age=' + (res.req.query.v ? 31536000 + ', immutable' : 0)),
}));
app.use(cookieSession({
  name: 'rb_session', keys: [SECRET], maxAge: 30 * 86400000,
  sameSite: 'lax', httpOnly: true, secure: process.env.NODE_ENV === 'production',
}));

app.use((req, res, next) => {
  res.set('X-Frame-Options', 'DENY');
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'same-origin');
  req.user = req.session.userId ? db.prepare('SELECT * FROM users WHERE id = ?').get(req.session.userId) : null;
  if (req.session.userId && !req.user) req.session = null;
  if (req.session && !req.session.csrf) req.session.csrf = crypto.randomBytes(16).toString('hex');
  Object.assign(res.locals, {
    user: req.user, csrf: req.session?.csrf, path: req.path, PLANS, TRIAL_DAYS, TYPES,
    flash: req.session?.flash || null, title: 'Relaybox', asset, SUPPORT_EMAIL: process.env.SUPPORT_EMAIL || '',
    fmtDate: (ts, tz) => (ts ? new Date(ts).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: tz || req.user?.timezone || 'UTC' }) : '—'),
  });
  if (req.session) delete req.session.flash;
  next();
});

// Public form endpoint: no CSRF (posted from customers' own websites).
app.use('/hooks', require('./routes/hooks'));

// CSRF protection for every other form post.
app.use((req, res, next) => {
  if (req.method !== 'POST') return next();
  const sent = req.body?._csrf || req.get('x-csrf-token');
  if (!sent || !req.session?.csrf || sent !== req.session.csrf) {
    return res.status(403).render('error', { title: 'Session expired', message: 'Your session expired. Go back, refresh the page and try again.' });
  }
  next();
});

app.get('/', (req, res) => res.render('home', { title: 'Relaybox — email automation for small businesses' }));
app.get('/pricing', (req, res) => res.render('pricing', { title: 'Pricing — Relaybox' }));
app.get('/healthz', (req, res) => res.json({ ok: true }));
app.use(require('./routes/auth'));
app.use('/app/billing', require('./routes/billing'));
app.use('/app', require('./routes/app'));

app.use((req, res) => res.status(404).render('error', { title: 'Not found', message: 'We could not find that page.' }));
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).render('error', { title: 'Something went wrong', message: 'An unexpected error occurred. Please try again.' });
});

const port = Number(process.env.PORT || 3000);
app.listen(port, () => {
  console.log(`Relaybox running on http://localhost:${port}`);
  console.log(`Billing: ${process.env.STRIPE_SECRET_KEY ? 'Stripe' : 'demo mode (set STRIPE_SECRET_KEY to enable Stripe)'}`);
  console.log(`Sending: connected mailboxes${process.env.SMTP_HOST ? ' + platform SMTP relay' : ' (others are simulated)'}`);
  if (process.env.DISABLE_WORKERS !== 'true') {
    autoReply.start(Number(process.env.POLL_INTERVAL_SECONDS || 60) * 1000);
    scheduler.start(30000);
  }
});
