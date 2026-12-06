// Subscriptions. With Stripe keys configured this uses Stripe Checkout + the Customer Portal.
// Without them the app runs in "demo billing" mode so the full flow can be tried locally.
const express = require('express');
const Stripe = require('stripe');
const db = require('../db');
const { PLANS, stripePriceFor, entitlement, runsThisMonth, activeAutomationCount } = require('../plans');

const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;
const router = express.Router();

function baseUrl(req) {
  return process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || `${req.protocol}://${req.get('host')}`;
}

router.use((req, res, next) => {
  if (!req.user) return res.redirect('/login');
  res.locals.ent = entitlement(req.user);
  res.locals.usage = { runs: runsThisMonth(req.user.id), active: activeAutomationCount(req.user.id) };
  next();
});

router.get('/', (req, res) => {
  if (req.query.success) res.locals.flash = { type: 'success', text: 'Thank you! Your subscription is being activated — this page updates as soon as payment is confirmed.' };
  res.render('app/billing', { title: 'Plan & billing', plans: Object.values(PLANS), stripeEnabled: !!stripe });
});

router.post('/checkout', async (req, res) => {
  const plan = PLANS[req.body.plan];
  if (!plan) return res.redirect('/app/billing');
  const user = req.user;

  if (!stripe) {
    db.prepare(`UPDATE users SET plan = ?, sub_status = 'active', current_period_end = ? WHERE id = ?`)
      .run(plan.id, Date.now() + 30 * 86400000, user.id);
    req.session.flash = { type: 'success', text: `You are now on the ${plan.name} plan (demo billing — no card was charged).` };
    return res.redirect('/app/billing');
  }

  const price = stripePriceFor(plan.id);
  if (!price) {
    req.session.flash = { type: 'error', text: `Billing for the ${plan.name} plan is not configured yet (missing STRIPE_PRICE_${plan.id.toUpperCase()}).` };
    return res.redirect('/app/billing');
  }
  // Existing subscribers change plans in the Customer Portal, so they are never billed twice.
  if (user.stripe_subscription_id && ['active', 'trialing', 'past_due'].includes(user.sub_status) && user.stripe_customer_id) {
    const portal = await stripe.billingPortal.sessions.create({ customer: user.stripe_customer_id, return_url: `${baseUrl(req)}/app/billing` });
    return res.redirect(303, portal.url);
  }
  let customer = user.stripe_customer_id;
  if (!customer) {
    customer = (await stripe.customers.create({ email: user.email, name: user.company, metadata: { user_id: String(user.id) } })).id;
    db.prepare('UPDATE users SET stripe_customer_id = ? WHERE id = ?').run(customer, user.id);
  }
  const session = await stripe.checkout.sessions.create({
    mode: 'subscription',
    customer,
    line_items: [{ price, quantity: 1 }],
    client_reference_id: String(user.id),
    subscription_data: { metadata: { user_id: String(user.id), plan: plan.id } },
    allow_promotion_codes: true,
    success_url: `${baseUrl(req)}/app/billing?success=1`,
    cancel_url: `${baseUrl(req)}/app/billing`,
  });
  res.redirect(303, session.url);
});

router.post('/portal', async (req, res) => {
  if (!stripe || !req.user.stripe_customer_id) return res.redirect('/app/billing');
  const portal = await stripe.billingPortal.sessions.create({ customer: req.user.stripe_customer_id, return_url: `${baseUrl(req)}/app/billing` });
  res.redirect(303, portal.url);
});

router.post('/cancel', (req, res) => {
  if (stripe) return res.redirect('/app/billing'); // with Stripe, cancel happens in the Customer Portal
  db.prepare(`UPDATE users SET sub_status = 'canceled' WHERE id = ?`).run(req.user.id);
  req.session.flash = { type: 'success', text: 'Subscription cancelled (demo billing). Your automations are paused.' };
  res.redirect('/app/billing');
});

// ---- Stripe webhook (mounted with a raw body parser in server.js) ----

function planFromPrice(priceId) {
  return Object.keys(PLANS).find((id) => stripePriceFor(id) === priceId) || null;
}

function applySubscription(sub) {
  const user =
    (sub.metadata?.user_id && db.prepare('SELECT * FROM users WHERE id = ?').get(Number(sub.metadata.user_id))) ||
    db.prepare('SELECT * FROM users WHERE stripe_customer_id = ?').get(sub.customer);
  if (!user) return;
  const item = sub.items?.data?.[0];
  const plan = planFromPrice(item?.price?.id) || sub.metadata?.plan || user.plan;
  const status = { active: 'active', trialing: 'trialing', past_due: 'past_due', unpaid: 'past_due' }[sub.status] || 'canceled';
  const periodEnd = (item?.current_period_end || sub.current_period_end || 0) * 1000 || null;
  db.prepare(`UPDATE users SET plan = ?, sub_status = ?, stripe_customer_id = ?, stripe_subscription_id = ?, current_period_end = ?, trial_ends_at = ? WHERE id = ?`)
    .run(plan, status, sub.customer, sub.id, periodEnd, sub.trial_end ? sub.trial_end * 1000 : null, user.id);
}

async function webhook(req, res) {
  if (!stripe || !process.env.STRIPE_WEBHOOK_SECRET) return res.status(404).end();
  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    return res.status(400).send(`Webhook signature verification failed: ${err.message}`);
  }
  try {
    const obj = event.data.object;
    if (event.type === 'checkout.session.completed' && obj.subscription) {
      applySubscription(await stripe.subscriptions.retrieve(obj.subscription));
    } else if (event.type.startsWith('customer.subscription.')) {
      applySubscription(obj);
    }
    res.json({ received: true });
  } catch (err) {
    console.error('Stripe webhook error', err);
    res.status(500).end();
  }
}

module.exports = router;
module.exports.webhook = webhook;
